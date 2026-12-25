require("dotenv").config({ path: require("node:path").resolve(__dirname, "../.env") });
const mongoose = require("mongoose");
const { reconcile } = require("./services/walletPosting.service");

async function run() {
  await mongoose.connect(process.env.MONGO_URI, { autoCreate: false, autoIndex: false });
  const report = await reconcile();
  console.log(JSON.stringify(report));
  if (report.issues.length) process.exitCode = 1;
}

run().catch(error => {
  console.error("Reconciliation failed:", error.name, error.code);
  process.exitCode = 1;
}).finally(() => mongoose.disconnect());
