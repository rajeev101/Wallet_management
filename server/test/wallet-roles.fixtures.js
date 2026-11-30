// Synthetic test values only. Never load deployment credentials or server/.env.
module.exports = Object.freeze({
  student: Object.freeze({ name: "Legacy Student", email: "student@example.test", password: "Student-Test123!", accountType: "student", student_id: "STU00001" }),
  customer: Object.freeze({ name: "Independent Customer", email: "customer@example.test", password: "Customer-Test12!", accountType: "customer", samagra_id: "00123456" }),
  admin: Object.freeze({ name: "Fixture Admin", email: "admin@example.test", password: "TestOnly-Admin-123!", accountType: "admin" }),
  vendor: Object.freeze({ name: "Regression Cafe", email: "vendor@example.test", phone: "5550100101" }),
  inactiveVendor: Object.freeze({ name: "Inactive Regression Shop", email: "inactive@example.test", active: false }),
  failedVendor: Object.freeze({ name: "Failed Delivery Shop", email: "failed-delivery@example.test" }),
  changedPassword: "Changed-Test456!",
  resetPassword: "Reset-Test789!",
  jwtSecret: "isolated-wallet-regression-test-only-signing-secret",
});