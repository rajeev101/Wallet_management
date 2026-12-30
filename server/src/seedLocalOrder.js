const mongoose = require("mongoose");
const path = require("node:path");
const { parsed, error } = require("dotenv").config({ path: path.resolve(__dirname, "../.env") });

async function run() {
  if (error) throw error;
  const uri = new URL(parsed.MONGO_URI);
  if (uri.protocol !== "mongodb:" || uri.host !== "127.0.0.1:27018" || uri.pathname !== "/cpac"
    || uri.searchParams.get("replicaSet") !== "walletLocal") throw new Error("Expected local wallet replica");
  await mongoose.connect(parsed.MONGO_URI, { directConnection: true });
  const hello = await mongoose.connection.db.command({ hello: 1 });
  if (hello.setName !== "walletLocal" || !hello.isWritablePrimary) throw new Error("Local primary unavailable");
  if (process.argv.includes("--upgrade-order-index")) {
    const { Order } = require("./models/order.model");
    await Order.init();
    const indexes = await Order.collection.indexes();
    const replacement = indexes.find(index => index.name === "unique_order_payment");
    if (!replacement?.unique || replacement.key.paymentId !== 1 ||
      replacement.partialFilterExpression?.paymentId?.$type !== "objectId") {
      throw new Error("Cannot verify partial payment index.");
    }
    const previous = indexes.find(index => index.name === "paymentId_1");
    if (previous) {
      if (!previous.unique || previous.key.paymentId !== 1 || Object.keys(previous.key).length !== 1) {
        throw new Error("Unexpected previous payment index.");
      }
      await Order.collection.dropIndex(previous.name);
    }
    console.log("Local payment index supports unpaid orders.");
    return;
  }
  const inserted = await require("./seeds/order")();
  console.log(`Local Order schema initialized. Inserted ${inserted} missing categories.`);
  if (process.argv.includes("--demo-checkout")) {
    const User = require("./models/user.model");
    const { OrderPolicy } = require("./models/orderCatalog.model");
    const { AuditEvent } = require("./models/catalogSupport.model");
    const parent = await require("./models/exploreCategory.model").findOne({ code: "order" });
    const merchant = await User.findOne({ accountType: "vendor", vendorStatus: "approved", email: "local-cafe-8597@example.test" });
    const admin = await User.findOne({ accountType: "admin", email: parsed.ADMIN_EMAIL });
    if (!merchant || !admin) throw new Error("Local demo merchant or admin missing.");
    await mongoose.connection.transaction(async session => {
      if (await OrderPolicy.exists({ parentId: parent._id }).session(session)) {
        throw new Error("Existing Order policy preserved; no demo policy was created.");
      }
      const policy = await new OrderPolicy({
        parentId: parent._id, merchantId: merchant._id, updatedBy: admin._id, acceptingOrders: true, walletEnabled: true,
        quoteSeconds: 300, zones: [{ code: "demo", pincodes: require("../../shared/orderPincodes.json"), fee: 0 }],
      }).save({ session });
      await AuditEvent.create([{ targetType: "OrderPolicy", targetId: policy._id, action: "create",
        actor: admin._id, reason: "Local demo checkout setup via seedLocalOrder", changes: { after: policy.toObject() },
        revision: policy.version }], { session });
    }, { writeConcern: { w: "majority" } });
    console.log("Local wallet-only demo policy created for the supported PIN codes. No cart or balance changed.");
  }
}

run().catch(error => {
  console.error("Local Order initialization failed:", error.name, error.code || (error.name === "Error" ? error.message : "Check the local replica and schema settings."));
  process.exitCode = 1;
}).finally(() => mongoose.disconnect());
