const test = require("node:test");
const assert = require("node:assert/strict");
const User = require("../src/models/user.model");
const Transaction = require("../src/models/transaction.model");
const Wallet = require("../src/models/wallet.model");
const { getDashboardStats } = require("../src/controllers/admin.controller");

test("dashboard vendor total counts approved vendors only", async () => {
  const originalUserCount = User.countDocuments;
  const originalTransactionCount = Transaction.countDocuments;
  const originalTransactionAggregate = Transaction.aggregate;
  const originalWalletAggregate = Wallet.aggregate;
  const userCountFilters = [];
  const customerMonthCounts = { current: 6, previous: 4 };
  const vendorRecords = [
    { accountType: "vendor", vendorStatus: "approved" },
    { accountType: "vendor", vendorStatus: "rejected" },
    { accountType: "vendor", vendorStatus: "unknown" },
  ];

  User.countDocuments = async (filter) => {
    userCountFilters.push(filter);
    if (filter.accountType === "vendor") return vendorRecords.filter((vendor) => vendor.vendorStatus === filter.vendorStatus).length;
    if (filter.accountType === "customer" && filter.createdAt?.$gte) {
      return filter.createdAt.$lt ? customerMonthCounts.previous : customerMonthCounts.current;
    }
    return 20;
  };
  Transaction.countDocuments = async () => 0;
  Transaction.aggregate = async () => [];
  Wallet.aggregate = async () => [];

  try {
    const res = {
      statusCode: 200,
      body: null,
      status(statusCode) { this.statusCode = statusCode; return this; },
      json(body) { this.body = body; return this; },
    };
    await getDashboardStats({}, res);

    assert.equal(res.statusCode, 200);
    assert.equal(res.body.stats.totalVendors, 1);
    assert.equal(res.body.stats.totalCustomers, 20);
    assert.equal(res.body.stats.customersThisMonth, 6);
    assert.equal(res.body.stats.customersLastMonth, 4);
    assert.equal(res.body.stats.customerMonthlyTrend, 50);
    assert.ok(userCountFilters.some((filter) =>
      filter.accountType === "vendor" && filter.vendorStatus === "approved"
    ));

    vendorRecords[0].vendorStatus = "rejected";
    await getDashboardStats({}, res);
    assert.equal(res.body.stats.totalVendors, 0);

    vendorRecords[0].vendorStatus = "approved";
    await getDashboardStats({}, res);
    assert.equal(res.body.stats.totalVendors, 1);

    customerMonthCounts.current = 3;
    await getDashboardStats({}, res);
    assert.equal(res.body.stats.customerMonthlyTrend, -25);
  } finally {
    User.countDocuments = originalUserCount;
    Transaction.countDocuments = originalTransactionCount;
    Transaction.aggregate = originalTransactionAggregate;
    Wallet.aggregate = originalWalletAggregate;
  }
});
