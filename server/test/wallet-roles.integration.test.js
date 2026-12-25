const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID, createHash } = require("node:crypto");
const { once } = require("node:events");
const Module = require("node:module");
const mongoose = require("mongoose");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const fixtures = require("./wallet-roles.fixtures");

// Intentionally not configurable: never use dotenv, connectDB, server.js,
// bootstrapAdmin, production URIs, or an existing database in this suite.
const databaseName = `wallet_roles_test_${randomUUID().replaceAll("-", "")}`;
const { MongoMemoryReplSet } = require("mongodb-memory-server");
const assertSafeConnection = () => {
  assert.match(databaseName, /^wallet_roles_test_[a-f0-9]{32}$/);
  assert.ok(databaseName.length <= 63, "MongoDB database names are limited to 63 characters");
  assert.equal(mongoose.connection.name, databaseName);
  assert.equal(mongoose.connection.host, "127.0.0.1");
  assert.notEqual(mongoose.connection.port, 27017);
};

test("wallet role backend regressions (isolated real local MongoDB)", { concurrency: false, timeout: 120000 }, async (t) => {
  let server;
  const replica = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  const mongoUri = replica.getUri(databaseName);
  const savedCache = new Map();
  const savedEnv = new Map();
  const onboardingCalls = [];
  const otpCalls = [];
  const resetSuccessCalls = [];
  let failOnboarding = false;

  // Insert stubs BEFORE app/controllers load. In particular auth.controller
  // destructures utils/email exports, so replacing them afterward is too late.
  const cacheStub = (request, exports) => {
    const filename = require.resolve(request);
    savedCache.set(filename, require.cache[filename]);
    const stub = new Module(filename, module);
    stub.filename = filename;
    stub.loaded = true;
    stub.exports = exports;
    require.cache[filename] = stub;
  };
  const setEnv = (key, value) => {
    savedEnv.set(key, process.env[key]);
    process.env[key] = value;
  };

  t.after(async () => {
    try {
      if (server) {
        const closed = new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
        server.closeAllConnections();
        await closed;
      }
    } finally {
      try {
        await mongoose.disconnect();
      } finally {
        await replica.stop();
        for (const [filename, previous] of savedCache) {
          if (previous) require.cache[filename] = previous;
          else delete require.cache[filename];
        }
        for (const [key, previous] of savedEnv) {
          if (previous === undefined) delete process.env[key];
          else process.env[key] = previous;
        }
      }
    }
  });

  setEnv("JWT_SECRET", fixtures.jwtSecret);
  setEnv("MONGO_URI", mongoUri);
  setEnv("MONGODB_URI", mongoUri);
  cacheStub("../src/services/email.service", {}); // Avoid unused SMTP startup/verification.
  cacheStub("../src/utils/email", {
    sendOTPEmail: async (email, otp) => { otpCalls.push({ email, otp }); return true; },
    sendPasswordResetSuccessEmail: async (email, name) => { resetSuccessCalls.push({ email, name }); return true; },
  });
  const onboarding = require("../src/services/vendorOnboarding.service");
  const originalOnboarding = onboarding.sendVendorOnboardingEmail;
  onboarding.sendVendorOnboardingEmail = async (payload) => {
    onboardingCalls.push({ ...payload });
    if (failOnboarding) throw new Error("Synthetic email delivery failure");
  };
  t.after(() => { onboarding.sendVendorOnboardingEmail = originalOnboarding; });

  assert.equal(mongoose.connection.readyState, 0, "Suite must start disconnected");
  await mongoose.connect(mongoUri, { serverSelectionTimeoutMS: 5000 });
  assertSafeConnection();
  // Check before loading models: their automatic index/collection creation
  // would otherwise race this empty-database ownership check.
  assert.deepEqual(await mongoose.connection.db.listCollections().toArray(), []);

  const app = require("../src/app");
  const User = require("../src/models/user.model");
  const Wallet = require("../src/models/wallet.model");
  const Transaction = require("../src/models/transaction.model");
  const OTP = require("../src/models/otp.model");
  const Notification = require("../src/models/notification.model");
  const ensureUserWallets = require("../src/utils/ensureUserWallets");

  await Promise.all([User.init(), Wallet.init(), Transaction.init(), OTP.init(), Notification.init()]);

  const seed = async (fixture) => User.create({ ...fixture, password: await bcrypt.hash(fixture.password, 10), accountVerificationStatus: "verified" });
  const student = await seed(fixtures.student);
  const admin = await seed(fixtures.admin);
  const untouchedStudent = await User.create({
    name: "Untouched Student", email: "untouched@example.test", accountType: "student", password: student.password, student_id: "STU00002", accountVerificationStatus: "verified",
  });
  const studentWallet = await Wallet.create({ owner: student._id, ownerType: "student", balance: 137.5 });
  const { initializeLedger, reconcile } = require("../src/services/walletPosting.service");
  await initializeLedger();
  let customer;
  let vendor;
  let inactiveVendor;
  const tokens = {};
  const topups = {};
  const payments = {};

  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const baseUrl = `http://127.0.0.1:${server.address().port}/api/v1`;
  const request = async (method, path, body, token, expectedStatus = 200) => {
    if (method !== "GET" && /^\/(auth\/pay|admin\/add-money|(admin|auth)\/wallet\/request)/.test(path)) {
      body = { idempotencyKey: randomUUID(), ...body };
    }
    const response = await fetch(`${baseUrl}${path}`, {
      method,
      headers: { ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(10000),
    });
    const result = await response.json();
    // Do not dump response bodies: assertions must never print generated credentials.
    assert.equal(response.status, expectedStatus, `${method} ${path}: ${result.message || "unexpected status"}`);
    if (expectedStatus < 400) assert.equal(result.success, true);
    return result;
  };
  const login = (fixture, expectedStatus = 200, accountType = fixture.accountType) => request(
    "POST", "/auth/login", { email: fixture.email, password: fixture.password, ...(accountType ? { accountType } : {}) }, undefined, expectedStatus,
  );
  const walletOf = (user) => Wallet.findOne({ owner: user._id });
  const financialSnapshot = async () => ({
    wallets: await Wallet.find().sort({ _id: 1 }).lean(),
    transactions: await Transaction.find().sort({ _id: 1 }).lean(),
    notifications: await Notification.find().sort({ _id: 1 }).lean(),
  });
  const vendorCredentials = (email) => ({ email, password: onboardingCalls.find((call) => call.email === email)?.password, accountType: "vendor" });
  const assertSecretAbsent = (response, secret) => {
    assert.ok(!JSON.stringify(response).includes(secret), "Response must not contain generated password");
    assert.equal(response.vendor?.password, undefined);
  };

  await t.test("01 existing Student login and startup repair preserve balances without completed transactions", async () => {
    assert.equal(await Transaction.countDocuments({ status: "completed" }), 0);
    assert.equal(await ensureUserWallets(), 2);
    assert.equal(await ensureUserWallets(), 0);
    assert.equal((await walletOf(student)).balance, 137.5);
    assert.equal((await walletOf(untouchedStudent)).ownerType, "student");
    const result = await login(fixtures.student, 200, null);
    tokens.student = result.token;
    assert.ok(tokens.student);
    assert.equal(result.user.accountType, "student");
    assert.equal(result.user.walletBalance, 137.5);
    assert.equal(result.user.password, undefined);
    assert.equal((await request("GET", "/auth/profile", undefined, tokens.student)).user.walletBalance, 137.5);
    tokens.admin = (await login(fixtures.admin)).token;
  });

  await t.test("02 Customer signup and role-specific login remain independent of Student accounts", async () => {
    const before = await walletOf(student);
    const result = await request("POST", "/auth/signup", fixtures.customer, undefined, 201);
    customer = await User.findById(result.user._id);
    assert.equal(result.user.accountType, "customer");
    assert.equal(result.user.password, undefined);
    assert.equal(result.user.accountVerificationStatus, "unverified", "New registrations must default to unverified");
    // Grandfather this fixture Customer as verified so later wallet/payment assertions are unaffected;
    // dedicated verification-workflow coverage lives in its own test below.
    await User.updateOne({ _id: customer._id }, { accountVerificationStatus: "verified" });
    assert.equal(result.user.walletBalance, 0);
    assert.ok(await bcrypt.compare(fixtures.customer.password, customer.password));
    const customerLogin = await login(fixtures.customer);
    tokens.customer = customerLogin.token;
    assert.equal(customerLogin.user.accountType, "customer");
    assert.equal(customerLogin.user.walletBalance, 0);
    for (const [fixture, wrongRole] of [[fixtures.customer, "student"], [fixtures.student, "customer"], [fixtures.customer, "admin"]]) {
      assert.equal((await login(fixture, 200, wrongRole)).user.accountType, fixture.accountType);
    }
    assert.equal((await walletOf(student)).balance, before.balance);
    const newStudent = await request("POST", "/auth/signup", {
      name: "New Student", email: "new-student@example.test", password: fixtures.student.password, student_id: "STU00003",
    }, undefined, 201);
    assert.equal(newStudent.user.accountType, "student", "Legacy signup still defaults to Student");
    await request("POST", "/auth/signup", { ...fixtures.customer, email: " CUSTOMER@EXAMPLE.TEST ", samagra_id: "11223344" }, undefined, 400);
  });

  await t.test("03 wallets have independent IDs, correct owner types, and real unique owner/email indexes", async () => {
    const customerWallet = await walletOf(customer);
    assert.equal(customerWallet.ownerType, "customer");
    assert.notEqual(String(customerWallet._id), String(studentWallet._id));
    for (const user of await User.find()) {
      const wallets = await Wallet.find({ owner: user._id });
      assert.equal(wallets.length, 1);
      assert.equal(wallets[0].ownerType, user.accountType);
    }
    const userIndexes = await User.collection.indexes();
    const walletIndexes = await Wallet.collection.indexes();
    assert.ok(userIndexes.some((index) => index.key.email === 1 && index.unique));
    assert.ok(walletIndexes.some((index) => index.key.owner === 1 && index.unique));
    await assert.rejects(User.create({ name: "Duplicate", email: fixtures.customer.email.toUpperCase(), password: "test-only-hash", accountType: "student", student_id: "INDEX001" }), { code: 11000 });
    await assert.rejects(Wallet.create({ owner: customer._id, ownerType: "student", balance: 999 }), { code: 11000 });
    assert.equal((await walletOf(customer)).balance, 0);
    assert.equal(await User.countDocuments({ email: fixtures.customer.email }), 1);
  });

  await t.test("04 only admins provision vendors; public privileged signup is blocked; onboarding is random, hashed, and private", async () => {
    for (const accountType of ["vendor", "admin"]) {
      await request("POST", "/auth/signup", { name: "Forbidden Signup", email: `${accountType}-signup@example.test`, password: fixtures.student.password, accountType }, undefined, 400);
      assert.equal(await User.countDocuments({ email: `${accountType}-signup@example.test` }), 0);
    }
    for (const [token, status] of [[undefined, 401], [tokens.student, 403], [tokens.customer, 403]]) {
      await request("POST", "/admin/vendors", fixtures.vendor, token, status);
    }
    assert.equal(await User.countDocuments({ email: fixtures.vendor.email }), 0);
    assert.equal(onboardingCalls.length, 0);
    // A client-asserted admin claim must not override the current database role.
    const forgedRole = jwt.sign({ userId: String(customer._id), accountType: "admin" }, fixtures.jwtSecret);
    await request("POST", "/admin/vendors", fixtures.vendor, forgedRole, 403);
    for (const fixture of [fixtures.vendor, fixtures.inactiveVendor]) {
      const result = await request("POST", "/admin/vendors", { ...fixture, password: "ClientChosenPasswordMustBeIgnored" }, tokens.admin, 201);
      const stored = await User.findById(result.vendor._id);
      const call = onboardingCalls.find((entry) => entry.email === fixture.email);
      assert.ok(call && typeof call.password === "string");
      assert.ok(/^[A-Za-z0-9_-]{32,}$/.test(call.password), "At least 192 bits of base64url password material");
      assert.ok(Buffer.from(call.password, "base64url").length >= 24);
      assert.ok(call.password !== "ClientChosenPasswordMustBeIgnored");
      assert.ok(stored.password !== call.password && /^\$2[aby]\$/.test(stored.password), "Only a bcrypt hash is persisted");
      assert.ok(await bcrypt.compare(call.password, stored.password));
      assertSecretAbsent(result, call.password);
      assert.equal(stored.accountType, "vendor");
      assert.equal((await walletOf(stored)).ownerType, "vendor");
      assert.equal((await walletOf(stored)).balance, 0);
      if (fixture === fixtures.vendor) vendor = stored;
      else inactiveVendor = stored;
    }
    assert.ok(onboardingCalls[0].password !== onboardingCalls[1].password, "Independent onboarding passwords");
    tokens.vendor = (await login(vendorCredentials(fixtures.vendor.email))).token;
    await request("POST", "/admin/vendors", fixtures.vendor, tokens.vendor, 403);
    await request("POST", "/admin/vendors", fixtures.vendor, tokens.admin, 409);
    assert.equal(onboardingCalls.length, 2);
  });

  await t.test("05 admin list/search/activation and inactive vendor login, existing token, and recipient rejection", async () => {
    const list = await request("GET", "/admin/vendors", undefined, tokens.admin);
    assert.equal(list.vendors.length, 2);
    for (const row of list.vendors) assert.equal(row.password, undefined);
    for (const search of ["regression cafe", fixtures.vendor.email, fixtures.vendor.phone]) {
      const result = await request("GET", `/admin/vendors?search=${encodeURIComponent(search)}`, undefined, tokens.admin);
      assert.deepEqual(result.vendors.map((row) => row._id), [String(vendor._id)]);
    }
    assert.deepEqual((await request("GET", "/admin/vendors?search=no-such-shop", undefined, tokens.admin)).vendors, []);
    const before = await financialSnapshot();
    await request("PUT", `/admin/vendor/${vendor._id}/deactivate`, {}, tokens.admin);
    assert.equal((await User.findById(vendor._id)).vendorStatus, "rejected");
    assert.equal((await login(vendorCredentials(fixtures.vendor.email), 403)).token, undefined);
    for (const path of ["/auth/profile", "/auth/transactions", "/auth/notifications"]) {
      await request("GET", path, undefined, tokens.vendor, 403);
    }
    await request("POST", "/auth/pay", { vendorId: String(vendor._id), amount: 1 }, tokens.student, 403);
    await request("GET", `/auth/vendors/${vendor._id}`, undefined, tokens.student, 404);
    assert.deepEqual((await request("GET", "/auth/vendors", undefined, tokens.customer)).vendors, []);
    for (const status of ["pending", "rejected"]) {
      await User.updateOne({ _id: inactiveVendor._id }, { vendorStatus: status });
      assert.equal((await login(vendorCredentials(fixtures.inactiveVendor.email), 403)).token, undefined);
      await request("POST", "/auth/pay", { vendorId: String(inactiveVendor._id), amount: 1 }, tokens.student, 403);
    }
    assert.deepEqual(await financialSnapshot(), before);
    await request("PUT", `/admin/vendor/${vendor._id}/activate`, {}, tokens.student, 403);
    await request("PUT", `/admin/vendor/${student._id}/activate`, {}, tokens.admin, 404);
    const activated = await request("PUT", `/admin/vendor/${vendor._id}/activate`, {}, tokens.admin);
    assert.equal(activated.vendor.vendorStatus, "approved");
    tokens.vendor = (await login(vendorCredentials(fixtures.vendor.email))).token;
    await request("GET", "/auth/profile", undefined, tokens.vendor);
    assert.equal((await request("GET", `/auth/vendors/${vendor._id}`, undefined, tokens.customer)).vendor._id, String(vendor._id));
    assert.deepEqual((await request("GET", "/auth/vendors", undefined, tokens.student)).vendors.map((row) => row._id), [String(vendor._id)]);
  });

  await t.test("06 failed onboarding retains neither user nor wallet and permits a clean retry", async () => {
    const usersBefore = await User.countDocuments();
    const walletsBefore = await Wallet.countDocuments();
    failOnboarding = true;
    try {
      const result = await request("POST", "/admin/vendors", fixtures.failedVendor, tokens.admin, 503);
      assertSecretAbsent(result, onboardingCalls.at(-1).password);
    } finally { failOnboarding = false; }
    assert.equal(await User.countDocuments({ email: fixtures.failedVendor.email }), 0);
    assert.equal(await User.countDocuments(), usersBefore);
    assert.equal(await Wallet.countDocuments(), walletsBefore);
    const retry = await request("POST", "/admin/vendors", fixtures.failedVendor, tokens.admin, 201);
    assert.ok(retry.vendor._id);
    assert.equal(await User.countDocuments({ email: fixtures.failedVendor.email }), 1);
    assert.equal(await Wallet.countDocuments({ owner: retry.vendor._id }), 1);
    for (const wallet of await Wallet.find()) assert.ok(await User.exists({ _id: wallet.owner }), "No orphan wallets");
  });

  await t.test("07 Student and Customer top-up requests, isolated histories, admin approvals/rejections and direct credits", async () => {
    for (const [role, user, amount] of [["student", student, 100], ["customer", customer, 200]]) {
      const startingBalance = (await walletOf(user)).balance;
      const result = await request("POST", "/auth/wallet/request", { amount }, tokens[role], 201);
      topups[role] = result.transaction._id;
      assert.equal(result.transaction.status, "pending");
      assert.equal(result.transaction.toWallet, String((await walletOf(user))._id));
      assert.equal((await walletOf(user)).balance, startingBalance);
      await request("PUT", `/admin/wallet/request/${topups[role]}`, { status: "approved" }, tokens[role], 403);
      const approved = await request("PUT", `/admin/wallet/request/${topups[role]}`, { status: "approved" }, tokens.admin);
      assert.equal(approved.transaction.status, "completed");
      assert.equal(approved.transaction.createdBy, String(admin._id));
      assert.equal((await walletOf(user)).balance, startingBalance + amount);
      await request("PUT", `/admin/wallet/request/${topups[role]}`, { status: "approved" }, tokens.admin, 400);
      assert.equal((await walletOf(user)).balance, startingBalance + amount);
      const own = await request("GET", "/auth/wallet/requests", undefined, tokens[role]);
      assert.deepEqual(own.requests.map((row) => row._id), [topups[role]]);
      assert.equal(own.requests[0].accountHolder.accountType, role);
      assert.ok((await request("GET", "/auth/notifications", undefined, tokens[role])).notifications.some((row) => row.type === "wallet_status"));
    }
    const requests = (await request("GET", "/admin/wallet/requests", undefined, tokens.admin)).requests;
    assert.equal(requests.find((row) => row._id === topups.customer).student, undefined);
    assert.equal(requests.find((row) => row._id === topups.customer).customer._id, String(customer._id));
    const rejected = await request("POST", "/auth/wallet/request", { amount: 13 }, tokens.customer, 201);
    await request("PUT", `/admin/wallet/request/${rejected.transaction._id}`, { status: "rejected" }, tokens.admin);
    assert.equal((await Transaction.findById(rejected.transaction._id)).status, "failed");
    assert.equal((await walletOf(customer)).balance, 200);
    for (const [role, user] of [["student", student], ["customer", customer]]) {
      const result = await request("POST", "/admin/add-money", { [`${role}Id`]: String(user._id), amount: 10 }, tokens.admin);
      assert.equal(result[role].accountType, role);
      assert.equal(result.transaction.status, "completed");
      assert.equal(result.transaction.createdBy, String(admin._id));
    }
    assert.equal((await walletOf(student)).balance, 247.5);
    assert.equal((await walletOf(customer)).balance, 210);
  });

  await t.test("08 QR vendor ID payments debit each payer independently and never mislabel Customer transactions", async () => {
    // Vendor QR currently carries the raw vendor ObjectId; the scanner sends
    // that ID as vendorId with the selected amount (not a wallet or Student ID).
    const qrPayload = String(vendor._id);
    const vendorStart = (await walletOf(vendor)).balance;
    for (const [role, user, amount, expectedBalance] of [["student", student, 25, 222.5], ["customer", customer, 40, 170]]) {
      const other = role === "student" ? customer : student;
      const otherBalance = (await walletOf(other)).balance;
      const result = await request("POST", "/auth/pay", { vendorId: qrPayload, amount }, tokens[role]);
      payments[role] = result.transaction._id;
      assert.equal(result.newBalance, expectedBalance);
      assert.equal(result.transaction.status, "completed");
      assert.equal(result.transaction.type, "payment");
      assert.equal(result.transaction.createdBy, String(user._id));
      assert.equal(result.transaction.fromWallet, String((await walletOf(user))._id));
      assert.equal(result.transaction.toWallet, String((await walletOf(vendor))._id));
      assert.equal((await walletOf(other)).balance, otherBalance);
      assert.equal((await request("GET", "/auth/profile", undefined, tokens[role])).user.walletBalance, expectedBalance);
    }
    assert.equal((await walletOf(vendor)).balance, vendorStart + 65);
    for (const role of ["student", "customer"]) {
      const rows = (await request("GET", "/auth/transactions", undefined, tokens[role])).transactions;
      assert.ok(rows.some((row) => row._id === payments[role]));
      assert.ok(!rows.some((row) => row._id === payments[role === "student" ? "customer" : "student"]));
      for (const row of rows) {
        assert.equal(row.accountHolder.accountType, role);
        assert.equal(row[role].accountType, role);
        assert.equal(row[role === "customer" ? "student" : "customer"], undefined);
      }
    }
    const untouchedToken = jwt.sign({ userId: String(untouchedStudent._id) }, fixtures.jwtSecret);
    assert.deepEqual((await request("GET", "/auth/transactions", undefined, untouchedToken)).transactions, []);
    const vendorRows = (await request("GET", "/auth/transactions", undefined, tokens.vendor)).transactions;
    assert.deepEqual(new Set(vendorRows.map((row) => row._id)), new Set(Object.values(payments)));
    const adminRows = (await request("GET", "/admin/transactions", undefined, tokens.admin)).transactions;
    for (const rows of [vendorRows, adminRows]) {
      const customerPayment = rows.find((row) => row._id === payments.customer);
      assert.equal(customerPayment.customer._id, String(customer._id));
      assert.equal(customerPayment.accountHolder.accountType, "customer");
      assert.equal(customerPayment.student, undefined);
      assert.equal(customerPayment.vendor._id, String(vendor._id));
    }
    assert.deepEqual((await request("GET", "/admin/students", undefined, tokens.admin)).students.filter((row) => row._id === String(customer._id)), []);
    assert.deepEqual((await request("GET", "/admin/customers?search=independent", undefined, tokens.admin)).customers.map((row) => row._id), [String(customer._id)]);
    await request("PUT", `/admin/wallet/request/${payments.customer}`, { status: "approved" }, tokens.admin, 400);
    const balances = await Wallet.find().sort({ _id: 1 }).lean();
    assert.equal(await ensureUserWallets(), 0);
    assert.deepEqual(await Wallet.find().sort({ _id: 1 }).lean(), balances);
  });

  await t.test("09 insufficient funds, non-vendor recipients, vendor/admin senders and unauthorized payments are side-effect free", async () => {
    const before = await financialSnapshot();
    for (const role of ["student", "customer"]) {
      const insufficient = await request("POST", "/auth/pay", { vendorId: String(vendor._id), amount: 100000 }, tokens[role], 400);
      assert.match(insufficient.message, /insufficient/i);
      for (const recipient of [student, customer, admin]) {
        await request("POST", "/auth/pay", { vendorId: String(recipient._id), amount: 1 }, tokens[role], 404);
      }
      await request("POST", "/auth/pay", { vendorId: String(inactiveVendor._id), amount: 1 }, tokens[role], 403);
      for (const amount of [0, -1, "not-a-number"]) {
        await request("POST", "/auth/pay", { vendorId: String(vendor._id), amount }, tokens[role], 400);
        await request("POST", "/auth/wallet/request", { amount }, tokens[role], 400);
      }
    }
    for (const role of ["vendor", "admin"]) {
      await request("POST", "/auth/pay", { vendorId: String(vendor._id), amount: 1 }, tokens[role], 403);
      await request("POST", "/auth/wallet/request", { amount: 1 }, tokens[role], 403);
    }
    await request("POST", "/auth/pay", { vendorId: String(vendor._id), amount: 1 }, undefined, 401);
    await request("POST", "/auth/wallet/request", { amount: 1 }, undefined, 401);
    assert.deepEqual(await financialSnapshot(), before);
  });

  await t.test("account verification gates the barcode scanner (vendor lookup and payment) until an admin verifies the account", async () => {
    const newStudentSignup = await request("POST", "/auth/signup", {
      name: "Unverified Student", email: "unverified-student@example.test", password: fixtures.student.password, student_id: "STU00099",
    }, undefined, 201);
    assert.equal(newStudentSignup.user.accountVerificationStatus, "unverified", "New registrations must default to unverified");
    const unverifiedUser = await User.findById(newStudentSignup.user._id);
    const unverifiedToken = (await login({ email: unverifiedUser.email, password: fixtures.student.password, accountType: "student" })).token;

    const before = await financialSnapshot();

    // Unverified Students/Customers cannot open or use the barcode scanner (vendor lookup or payment), enforced server-side.
    const blockedPay = await request("POST", "/auth/pay", { vendorId: String(vendor._id), amount: 1 }, unverifiedToken, 403);
    assert.equal(blockedPay.code, "ACCOUNT_NOT_VERIFIED");
    assert.match(blockedPay.message, /not verified.*contact the admin/i);
    const blockedVendor = await request("GET", `/auth/vendors/${vendor._id}`, undefined, unverifiedToken, 403);
    assert.equal(blockedVendor.code, "ACCOUNT_NOT_VERIFIED");
    assert.deepEqual(await financialSnapshot(), before, "Blocked scanner access must be side-effect free");

    // Only authorized admins can verify accounts; a direct API call by the account owner or an anonymous caller is rejected.
    await request("PUT", `/admin/accounts/${unverifiedUser._id}/verify`, undefined, undefined, 401);
    await request("PUT", `/admin/accounts/${unverifiedUser._id}/verify`, undefined, unverifiedToken, 403);
    await request("PUT", `/admin/accounts/${vendor._id}/verify`, undefined, tokens.admin, 404);
    assert.equal((await User.findById(unverifiedUser._id)).accountVerificationStatus, "unverified");

    const verifyResult = await request("PUT", `/admin/accounts/${unverifiedUser._id}/verify`, undefined, tokens.admin);
    assert.equal(verifyResult.user.accountVerificationStatus, "verified");
    assert.equal((await User.findById(unverifiedUser._id)).accountVerificationStatus, "verified");

    // Verifying an already-verified account is idempotent.
    const repeatVerify = await request("PUT", `/admin/accounts/${unverifiedUser._id}/verify`, undefined, tokens.admin);
    assert.equal(repeatVerify.message, "Account is already verified.");
    assert.equal(repeatVerify.user.accountVerificationStatus, "verified");

    // Scanner access (vendor lookup) now succeeds; normal business rules (insufficient balance) still apply.
    const vendorLookup = await request("GET", `/auth/vendors/${vendor._id}`, undefined, unverifiedToken);
    assert.equal(vendorLookup.vendor._id, String(vendor._id));
    const paymentAttempt = await request("POST", "/auth/pay", { vendorId: String(vendor._id), amount: 5 }, unverifiedToken, 400);
    assert.match(paymentAttempt.message, /insufficient/i);
    assert.deepEqual(await financialSnapshot(), before, "No financial side effects from this verification workflow test");
  });

  await t.test("validation rejects direct invalid IDs and amounts without financial side effects", async () => {
    const before = await financialSnapshot();
    const userCount = await User.countDocuments();
    for (const identity of [undefined, null, "", "   "]) {
      const result = await request("POST", "/auth/signup", { ...fixtures.student, email: "invalid-student@example.test", student_id: identity }, undefined, 400);
      assert.equal(result.message, "Student ID is required.");
      await request("PUT", "/auth/profile", { name: student.name, student_id: identity === undefined ? null : identity }, tokens.student, 400);
    }
    for (const identity of ["AB12CD34", "123456789", "123@5678", "123 5678", "1234567", "", null]) {
      await request("POST", "/auth/signup", { ...fixtures.customer, email: "invalid-customer@example.test", samagra_id: identity }, undefined, 400);
      await request("PUT", "/auth/profile", { name: customer.name, samagra_id: identity }, tokens.customer, 400);
    }
    for (const password of ["1234567", "12345678901234567"]) {
      await request("POST", "/auth/signup", { ...fixtures.customer, email: "invalid-password@example.test", samagra_id: "22334455", password }, undefined, 400);
    }
    for (const amount of [undefined, null, "", 0, -100, 10.5, "10.50", "100.25", "500.99", "100abc", "1,000", "1e2", "10.0", " 10", true, [], {}, Number.MAX_SAFE_INTEGER + 1]) {
      for (const [role, user] of [["student", student], ["customer", customer]]) {
        await request("POST", "/auth/wallet/request", { amount }, tokens[role], 400);
        await request("POST", "/auth/pay", { vendorId: String(vendor._id), amount }, tokens[role], 400);
        await request("POST", "/admin/add-money", { [`${role}Id`]: String(user._id), amount }, tokens.admin, 400);
      }
    }
    assert.equal(await User.countDocuments(), userCount);
    assert.deepEqual(await financialSnapshot(), before);
    await assert.rejects(Transaction.create({ type: "payment", amount: 10.5 }), /whole-number/);
    assert.deepEqual(await financialSnapshot(), before);
  });

  await t.test("unique Student and Samagra IDs reject signup/profile conflicts and concurrent case variants", async () => {
    const before = await financialSnapshot();
    for (const [role, fixture, field] of [["student", fixtures.student, "student_id"], ["customer", fixtures.customer, "samagra_id"]]) {
      const result = await request("POST", "/auth/signup", { ...fixture, email: `duplicate-${role}@example.test`, [field]: ` ${fixture[field].toLowerCase()} ` }, undefined, 409);
      assert.match(result.message, /ID is already in use/);
    }
    await request("PUT", "/auth/profile", { name: student.name, student_id: "stu00002" }, tokens.student, 409);
    assert.deepEqual(await financialSnapshot(), before);
    for (const [role, field, identity] of [["student", "student_id", "RACE0001"], ["customer", "samagra_id", "00000002"]]) {
      const responses = await Promise.all([identity, identity.toLowerCase()].map((value, index) => fetch(`${baseUrl}/auth/signup`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "Concurrent ID", email: `race-${role}-${index}@example.test`, password: fixtures.student.password, accountType: role, [field]: value }),
      })));
      assert.deepEqual(responses.map(response => response.status).sort(), [201, 409]);
      assert.equal(await User.countDocuments({ accountType: role, [field]: identity }).collation({ locale: "en", strength: 2 }), 1);
    }
    await request("PUT", "/auth/profile", { name: customer.name, samagra_id: "00000002" }, tokens.customer, 409);
    await request("PUT", "/auth/profile", { name: student.name, student_id: ` ${fixtures.student.student_id} ` }, tokens.student);
    await request("PUT", "/auth/profile", { name: customer.name, samagra_id: fixtures.customer.samagra_id }, tokens.customer);
    await request("POST", "/auth/signup", { name: "Separate ID namespace", email: "namespace@example.test", password: fixtures.student.password, accountType: "student", student_id: fixtures.customer.samagra_id }, undefined, 201);
  });

  await t.test("legacy missing Student ID blocks money operations until profile correction; decimal approvals cannot credit", async () => {
    const legacyId = new mongoose.Types.ObjectId();
    await User.collection.insertOne({ _id: legacyId, name: "Legacy Missing ID", email: "legacy-missing-id@example.test", password: student.password, accountType: "student", accountVerificationStatus: "verified" });
    const legacyToken = jwt.sign({ userId: String(legacyId) }, fixtures.jwtSecret);
    await request("GET", "/auth/profile", undefined, legacyToken);
    const before = await financialSnapshot();
    for (const [path, body, token] of [["/auth/wallet/request", { amount: 10 }, legacyToken], ["/auth/pay", { vendorId: String(vendor._id), amount: 10 }, legacyToken], ["/admin/add-money", { studentId: String(legacyId), amount: 10 }, tokens.admin]]) {
      const result = await request("POST", path, body, token, 400);
      assert.equal(result.message, "Student ID is required.");
    }
    assert.deepEqual(await financialSnapshot(), before);
    await request("PUT", "/auth/profile", { name: "Legacy Missing ID", student_id: "LEGACY01" }, legacyToken);
    assert.equal((await User.findById(legacyId)).student_id, "LEGACY01");
    const pendingId = new mongoose.Types.ObjectId();
    await Transaction.collection.insertOne({ _id: pendingId, type: "wallet_topup", amount: 10.5, status: "pending", toWallet: studentWallet._id });
    const balance = (await walletOf(student)).balance;
    await request("PUT", `/admin/wallet/request/${pendingId}`, { status: "approved" }, tokens.admin, 400);
    assert.equal((await walletOf(student)).balance, balance);
    assert.equal((await Transaction.findById(pendingId)).status, "pending");
    await request("PUT", `/admin/wallet/request/${pendingId}`, { status: "rejected" }, tokens.admin);
    assert.equal((await Transaction.findById(pendingId)).status, "failed");
  });

  await t.test("10 password change and OTP reset enforce current passwords, verified expiring grants, and no replay/bypass", async () => {
    await request("PUT", "/auth/password", { currentPassword: fixtures.student.password, newPassword: fixtures.changedPassword }, undefined, 401);
    for (const [role, original] of [["student", fixtures.student], ["customer", fixtures.customer], ["vendor", vendorCredentials(fixtures.vendor.email)]]) {
      const user = await User.findOne({ email: original.email });
      const oldHash = user.password;
      await request("PUT", "/auth/password", { currentPassword: "incorrect-test-password", newPassword: fixtures.changedPassword }, tokens[role], 400);
      await request("PUT", "/auth/password", { currentPassword: original.password, newPassword: "short" }, tokens[role], 400);
      await request("PUT", "/auth/password", { currentPassword: original.password, newPassword: "12345678901234567" }, tokens[role], 400);
      assert.ok((await User.findById(user._id)).password === oldHash);
      await request("POST", "/auth/reset-password", { email: original.email, newPassword: fixtures.resetPassword }, undefined, 400);
      await request("POST", "/auth/reset-password", { email: original.email, newPassword: fixtures.resetPassword, resetToken: "unverified-test-token" }, undefined, 401);
      assert.ok((await User.findById(user._id)).password === oldHash);

      const issueGrant = async () => {
        await request("POST", "/auth/forgot-password", { email: original.email });
        const call = otpCalls.at(-1);
        assert.equal(call.email, original.email);
        assert.ok(/^\d{6}$/.test(call.otp));
        assert.equal((await OTP.findOne({ email: original.email })).otp, call.otp);
        const verified = await request("POST", "/auth/verify-otp", { email: original.email, otp: call.otp });
        assert.ok(typeof verified.resetToken === "string" && verified.resetToken.length === 64);
        const stored = await User.findById(user._id);
        assert.ok(stored.resetPasswordToken === createHash("sha256").update(verified.resetToken).digest("hex"));
        assert.ok(stored.resetPasswordToken !== verified.resetToken);
        assert.ok(stored.resetPasswordExpiresAt > new Date());
        assert.equal(await OTP.countDocuments({ email: original.email }), 0);
        await request("POST", "/auth/verify-otp", { email: original.email, otp: call.otp }, undefined, 401);
        return verified.resetToken;
      };
      const invalidatedByChange = await issueGrant();
      await request("PUT", "/auth/password", { currentPassword: original.password, newPassword: fixtures.changedPassword }, tokens[role]);
      await request("POST", "/auth/reset-password", { email: original.email, newPassword: fixtures.resetPassword, resetToken: invalidatedByChange }, undefined, 401);
      await login(original, 401);
      tokens[role] = (await login({ ...original, password: fixtures.changedPassword })).token;

      const invalidatedByNewOtp = await issueGrant();
      await request("POST", "/auth/forgot-password", { email: original.email });
      await request("POST", "/auth/reset-password", { email: original.email, newPassword: fixtures.resetPassword, resetToken: invalidatedByNewOtp }, undefined, 401);
      await request("POST", "/auth/verify-otp", { email: original.email, otp: "000000" }, undefined, 401);
      assert.equal((await OTP.findOne({ email: original.email })).attempts, 1);
      await OTP.updateOne({ email: original.email }, { expiresAt: new Date(Date.now() - 1000) });
      await request("POST", "/auth/verify-otp", { email: original.email, otp: otpCalls.at(-1).otp }, undefined, 401);
      const expiredGrant = await issueGrant();
      await User.updateOne({ _id: user._id }, { resetPasswordExpiresAt: new Date(Date.now() - 1000) });
      await request("POST", "/auth/reset-password", { email: original.email, newPassword: fixtures.resetPassword, resetToken: expiredGrant }, undefined, 401);

      const resetToken = await issueGrant();
      await request("POST", "/auth/reset-password", { email: fixtures.admin.email, newPassword: fixtures.resetPassword, resetToken }, undefined, 401);
      await request("POST", "/auth/reset-password", { email: original.email, newPassword: "short", resetToken }, undefined, 400);
      await request("POST", "/auth/reset-password", { email: original.email, newPassword: "12345678901234567", resetToken }, undefined, 400);
      await request("POST", "/auth/reset-password", { email: original.email, newPassword: fixtures.resetPassword, resetToken });
      const resetUser = await User.findById(user._id);
      assert.ok(await bcrypt.compare(fixtures.resetPassword, resetUser.password));
      assert.equal(resetUser.resetPasswordToken, null);
      assert.equal(resetUser.resetPasswordExpiresAt, null);
      assert.equal(resetSuccessCalls.at(-1).email, original.email);
      await request("POST", "/auth/reset-password", { email: original.email, newPassword: fixtures.changedPassword, resetToken }, undefined, 401);
      await login({ ...original, password: fixtures.changedPassword }, 401);
      await login({ ...original, password: fixtures.resetPassword });
    }
    // Exhausted OTPs cannot authorize reset even if the original code is known.
    await request("POST", "/auth/forgot-password", { email: fixtures.customer.email });
    const exhaustedOtp = otpCalls.at(-1).otp;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      await request("POST", "/auth/verify-otp", { email: fixtures.customer.email, otp: "000000" }, undefined, 401);
    }
    assert.equal(await OTP.countDocuments({ email: fixtures.customer.email }), 0);
    await request("POST", "/auth/verify-otp", { email: fixtures.customer.email, otp: exhaustedOtp }, undefined, 401);
    assert.equal((await walletOf(student)).balance, 222.5);
    assert.equal((await walletOf(customer)).balance, 170);
    assert.equal((await walletOf(vendor)).balance, 65);
  });

  await t.test("ledger reconciles legacy opening balances and completed postings only", async () => {
    await initializeLedger();
    assert.deepEqual((await reconcile()).issues, []);
  });
});