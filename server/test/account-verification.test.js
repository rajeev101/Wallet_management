const test = require("node:test");
const assert = require("node:assert/strict");
const User = require("../src/models/user.model");
const { verifyAccount } = require("../src/controllers/admin.controller");
const authMiddleware = require("../src/middlewares/auth.middleware");
const ensureAccountVerificationStatus = require("../src/utils/ensureAccountVerificationStatus");

const makeRes = () => ({
  statusCode: 200,
  body: null,
  status(statusCode) { this.statusCode = statusCode; return this; },
  json(body) { this.body = body; return this; },
});

test("ensureAccountVerificationStatus only grandfathers Student/Customer accounts literally missing the field", async () => {
  const originalUpdateMany = User.updateMany;
  let capturedFilter;
  let capturedUpdate;
  User.updateMany = async (filter, update) => {
    capturedFilter = filter;
    capturedUpdate = update;
    return { modifiedCount: 3 };
  };

  try {
    const count = await ensureAccountVerificationStatus();
    assert.equal(count, 3);
    assert.deepEqual(capturedFilter.accountType.$in, ["student", "customer"]);
    assert.deepEqual(capturedFilter.accountVerificationStatus, { $exists: false });
    assert.deepEqual(capturedUpdate.$set, { accountVerificationStatus: "verified" });
  } finally {
    User.updateMany = originalUpdateMany;
  }
});

test("ensureAccountVerificationStatus returns 0 when nothing needs migrating", async () => {
  const originalUpdateMany = User.updateMany;
  User.updateMany = async () => ({ modifiedCount: 0 });

  try {
    assert.equal(await ensureAccountVerificationStatus(), 0);
  } finally {
    User.updateMany = originalUpdateMany;
  }
});

test("admin verifyAccount returns 404 for a non-Student/Customer or missing id", async () => {
  const originalFindOne = User.findOne;
  User.findOne = () => ({ select: async () => null });

  try {
    const res = makeRes();
    await verifyAccount({ params: { id: "missing-id" } }, res);
    assert.equal(res.statusCode, 404);
    assert.equal(res.body.success, false);
  } finally {
    User.findOne = originalFindOne;
  }
});

test("admin verifyAccount flips unverified to verified and persists it", async () => {
  const originalFindOne = User.findOne;
  let saved = false;
  const mockUser = {
    _id: "student-id",
    accountVerificationStatus: "unverified",
    async save() { saved = true; },
    toJSON() { return { _id: this._id, accountVerificationStatus: this.accountVerificationStatus }; },
  };
  User.findOne = (filter) => {
    assert.deepEqual(filter.accountType.$in, ["student", "customer"]);
    return { select: async () => mockUser };
  };

  try {
    const res = makeRes();
    await verifyAccount({ params: { id: "student-id" } }, res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.success, true);
    assert.equal(mockUser.accountVerificationStatus, "verified");
    assert.equal(saved, true);
    assert.equal(res.body.message, "Account verified successfully.");
  } finally {
    User.findOne = originalFindOne;
  }
});

test("admin verifyAccount is idempotent for an already-verified account and does not re-save", async () => {
  const originalFindOne = User.findOne;
  let saved = false;
  const mockUser = {
    _id: "student-id",
    accountVerificationStatus: "verified",
    async save() { saved = true; },
  };
  User.findOne = () => ({ select: async () => mockUser });

  try {
    const res = makeRes();
    await verifyAccount({ params: { id: "student-id" } }, res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.message, "Account is already verified.");
    assert.equal(saved, false);
  } finally {
    User.findOne = originalFindOne;
  }
});

test("requireVerifiedAccount is wired onto auth middleware exports", () => {
  assert.equal(typeof authMiddleware.requireVerifiedAccount, "function");
});
