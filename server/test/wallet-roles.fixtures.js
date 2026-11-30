// Synthetic test values only. Never load deployment credentials or server/.env.
module.exports = Object.freeze({
  student: Object.freeze({ name: "Legacy Student", email: "student@example.test", password: "TestOnly-Student-123!", accountType: "student", student_id: "STU00001" }),
  customer: Object.freeze({ name: "Independent Customer", email: "customer@example.test", password: "TestOnly-Customer-123!", accountType: "customer", samagra_id: "AB12CD34" }),
  admin: Object.freeze({ name: "Fixture Admin", email: "admin@example.test", password: "TestOnly-Admin-123!", accountType: "admin" }),
  vendor: Object.freeze({ name: "Regression Cafe", email: "vendor@example.test", phone: "5550100101" }),
  inactiveVendor: Object.freeze({ name: "Inactive Regression Shop", email: "inactive@example.test", active: false }),
  failedVendor: Object.freeze({ name: "Failed Delivery Shop", email: "failed-delivery@example.test" }),
  changedPassword: "TestOnly-Changed-456!",
  resetPassword: "TestOnly-Reset-789!",
  jwtSecret: "isolated-wallet-regression-test-only-signing-secret",
});