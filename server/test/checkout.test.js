const test = require("node:test");
const assert = require("node:assert/strict");
const { once } = require("node:events");
const { randomUUID } = require("node:crypto");
const mongoose = require("mongoose");
const { MongoMemoryReplSet } = require("mongodb-memory-server");
require.cache[require.resolve("../src/services/email.service")] = { loaded: true, exports: {} };
const app = require("../src/app");
const generateToken = require("../src/utils/generateToken");
const User = require("../src/models/user.model");
const Wallet = require("../src/models/wallet.model");
const Transaction = require("../src/models/transaction.model");
const Cart = require("../src/models/cart.model");
const Explore = require("../src/models/exploreCategory.model");
const { Order, Checkout, CustomerAddress } = require("../src/models/order.model");
const { OrderCategory, OrderProduct, OrderVariant, OrderInventory, OrderMovement, OrderPolicy } = require("../src/models/orderCatalog.model");
const { initializeLedger, reconcile } = require("../src/services/walletPosting.service");

test("balance-checked unpaid orders and legacy paid delivery", async t => {
  process.env.JWT_SECRET = randomUUID();
  const db = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  let server;
  t.after(async () => {
    if (server) await new Promise(resolve => server.close(resolve));
    await mongoose.disconnect();
    await db.stop();
  });
  await mongoose.connect(db.getUri("checkout_test"));
  await require("../src/seeds/explore")();
  await require("../src/seeds/order")();
  await Promise.all([Cart.init(), Checkout.init(), Order.init(), CustomerAddress.init()]);
  const tokens = {};
  const users = {};
  for (const accountType of ["student", "customer", "vendor", "admin"]) {
    const user = await User.create({ accountType, name: `Test ${accountType}`, email: `${accountType}@example.test`,
      password: randomUUID(), student_id: "DEMO", samagra_id: "12345678", vendorStatus: "approved", accountVerificationStatus: "verified" });
    users[accountType] = user._id;
    tokens[accountType] = generateToken(user._id, { authVersion: 0 });
    await Wallet.create({ owner: user._id, ownerType: accountType, balance: accountType === "student" ? 5 : 0 });
  }
  await initializeLedger();
  const parent = await Explore.findOneAndUpdate({ code: "order" }, { active: true });
  const category = await OrderCategory.findOneAndUpdate({ code: "fruits" }, { active: true });
  await OrderPolicy.create({ parentId: parent._id, merchantId: users.vendor, updatedBy: users.admin,
    acceptingOrders: true, walletEnabled: true, quoteSeconds: 300, zones: [{ code: "demo", pincodes: ["452001"], fee: 0 }] });
  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  async function call(path, body, expected = 200, role = "student", method = body ? "POST" : "GET") {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/v1/${path}`, {
      method, headers: { Authorization: `Bearer ${tokens[role]}`, "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    const result = await res.json();
    if (expected) assert.equal(res.status, expected, `${path}: ${result.message}`);
    return { ...result, httpStatus: res.status };
  }
  let version = 0;
  const packs = [];
  for (const [name, price, quantity, packSize] of [["Apple", 30, 2, 250], ["Orange", 40, 1, 500]]) {
    const product = await OrderProduct.create({ categoryId: category._id, name, code: name.toLowerCase(),
      images: [{ imageKey: "a".repeat(64), position: 0, alt: name }] });
    const pack = await OrderVariant.createWithInventory({ productId: product._id, sku: name, unit: "g", packSize, price, active: true, updatedBy: users.admin });
    packs.push(pack);
    await OrderInventory.updateOne({ variantId: pack._id }, { onHand: quantity });
    product.status = "ACTIVE";
    await product.save();
    version = (await call(`order/cart/items/${pack._id}`, { quantity, priceVersion: 1, version }, 200, "student", "PUT")).version;
  }
  const data = { recipientName: "Demo Buyer", mobile: "9000000000", house: "Test house", streetArea: "Test street",
    city: "Indore", state: "MP", pincode: "452002", type: "HOME" };
  const { address } = await call("order/addresses", data, 201);
  const request = { addressId: address._id, addressVersion: 0, cartVersion: version };
  await call("order/checkout", request, 400);
  await call("order/checkout", request, 404, "customer");
  const edit = `order/addresses/${address._id}`;
  await call(edit, { version: 0, pincode: "452001" }, 200, "student", "PUT");
  request.addressVersion = 1;
  const { quote, balance } = await call("order/checkout", request, 201);
  assert.equal(balance, 5);
  assert.equal(quote.totals.payable, 100);
  assert.equal(quote.totals.deliveryCharge, 0);
  const body = { checkoutId: quote._id };
  await call("order/orders", { ...body, paymentMethod: "WALLET", idempotencyKey: randomUUID() }, 400);
  await call("order/orders", { ...body, paymentMethod: "COD" }, 400);
  await call("order/orders", { ...body, payable: 1 }, 400);
  await call("order/orders", body, 404, "customer");
  const insufficient = await call("order/orders", body, 400);
  assert.match(insufficient.message, /Insufficient/);
  assert.equal(await Order.countDocuments(), 0);
  assert.equal(await OrderMovement.countDocuments(), 0);
  assert.equal((await call("order/cart")).subtotal, 100);
  await call("admin/add-money", { studentId: users.student, amount: 95, idempotencyKey: randomUUID() }, 200, "admin");
  await Checkout.updateOne({ _id: quote._id }, { expiresAt: new Date(0) });
  await call("order/orders", body, 409);
  body.checkoutId = (await call("order/checkout", request, 201)).quote._id;
  await call(edit, { version: 1, landmark: "Test landmark" }, 200, "student", "PUT");
  await call("order/orders", body, 409);
  request.addressVersion = 2;
  body.checkoutId = (await call("order/checkout", request, 201)).quote._id;
  packs[0].price = 31;
  await packs[0].save();
  await call("order/orders", body, 409);
  packs[0].price = 30;
  await packs[0].save();
  await call("order/orders", body, 409);
  request.cartVersion = (await call(`order/cart/items/${packs[0]._id}`,
    { version, quantity: 2, priceVersion: packs[0].priceVersion }, 200, "student", "PUT")).version;
  body.checkoutId = (await call("order/checkout", request, 201)).quote._id;
  await OrderInventory.updateOne({ variantId: packs[1]._id }, { salesPaused: true });
  await call("order/orders", body, 409);
  await OrderInventory.updateOne({ variantId: packs[1]._id }, { salesPaused: false });
  const failure = t.mock.method(Order.prototype, "save", async () => { throw new Error("Forced order failure"); });
  await call("order/orders", body, 503);
  failure.mock.restore();
  assert.equal(await Transaction.countDocuments({ type: "payment" }), 0);
  assert.equal(await OrderMovement.countDocuments(), 0);
  assert.equal(await OrderInventory.countDocuments({ reserved: 0 }), 2);
  const stockBefore = await OrderInventory.find().sort("_id").lean();
  const competing = { checkoutId: (await call("order/checkout", request, 201)).quote._id };
  const attempts = await Promise.all([body, competing].map(input => call("order/orders", input, null)));
  assert.deepEqual(attempts.map(r => r.httpStatus).sort(), [201, 409]);
  const winner = attempts[0].httpStatus === 201 ? body : competing;
  const receipt = await call("order/orders", winner, 201);
  assert.equal(receipt.replayed, true);
  assert.equal(receipt.orderNo, attempts.find(r => r.httpStatus === 201).orderNo);
  assert.match(receipt.orderNo, /^MP-[A-F0-9]{20}$/);
  assert.equal(receipt.paymentStatus, "UNPAID");
  assert.equal(await Transaction.countDocuments({ type: "payment" }), 0);
  assert.equal((await Wallet.findOne({ owner: users.student })).balance, 100);
  assert.equal((await Wallet.findOne({ owner: users.vendor })).balance, 0);
  assert.equal((await call("order/cart")).items.length, 0);
  assert.equal(await OrderMovement.countDocuments(), 0);
  assert.deepEqual(await OrderInventory.find().sort("_id").lean(), stockBefore);
  await call(edit, { version: 2, house: "Changed" }, 200, "student", "PUT");
  await Explore.updateOne({ code: "order" }, { active: false });
  assert.equal((await call("order/orders")).orders.length, 1);
  const path = `order/orders/${receipt.orderNo}`;
  await call(path, undefined, 404, "customer");
  await call(`admin/${path}`, { version: 0, status: "DELIVERED", reason: "Skip" }, 409, "admin", "PATCH");
  const placed = await call(`admin/order/orders?status=PLACED&orderNo=${receipt.orderNo}`, undefined, 200, "admin");
  assert.deepEqual(placed.orders.map(row => row.orderNo), [receipt.orderNo]);
  assert.equal(placed.orders[0].paymentStatus, "UNPAID");
  await call(`admin/${path}`, { version: 0, status: "CONFIRMED", reason: "Advance" }, 409, "admin", "PATCH");
  const { order: unpaid } = await call(path);
  assert.equal(unpaid.paymentId, undefined);
  assert.equal(unpaid.paymentStatus, "UNPAID");
  assert.equal(unpaid.delivery.house, "Test house");
  assert.deepEqual((await reconcile()).issues, []);

  await Explore.updateOne({ code: "order" }, { active: true });
  request.addressVersion = 3;
  request.cartVersion = (await call(`order/cart/items/${packs[1]._id}`,
    { version: (await call("order/cart")).version, quantity: 1, priceVersion: 1 }, 200, "student", "PUT")).version;
  const retry = { checkoutId: (await call("order/checkout", request, 201)).quote._id };
  const repeats = await Promise.all([call("order/orders", retry, 201), call("order/orders", retry, 201)]);
  assert.equal(repeats[0].orderNo, repeats[1].orderNo);
  assert.notEqual(repeats[0].orderNo, receipt.orderNo);
  assert.equal(await Order.countDocuments({ paymentStatus: "UNPAID" }), 2);

  // Simulate a previously paid record from before paymentStatus existed.
  const legacy = await Order.findOne({ orderNo: receipt.orderNo }).lean();
  delete legacy.paymentStatus;
  const legacyNo = "MP-LEGACY";
  await Order.collection.insertOne({ ...legacy, _id: new mongoose.Types.ObjectId(), orderNo: legacyNo,
    checkoutId: new mongoose.Types.ObjectId(), paymentId: new mongoose.Types.ObjectId(), paymentMethod: "WALLET" });
  for (const line of legacy.items) await OrderInventory.updateOne({ variantId: line.variantId }, { reserved: line.quantity });
  const paidPath = `order/orders/${legacyNo}`;
  assert.equal((await call(paidPath)).order.paymentStatus, "PAID");
  for (const [index, status] of ["CONFIRMED", "PROCESSING", "DELIVERED"].entries()) {
    await call(`admin/${paidPath}`, { version: index, status, reason: "QA" }, 200, "admin", "PATCH");
  }
  const { order } = await call(paidPath);
  await call(`admin/${paidPath}`, { version: 2, status: "DELIVERED", reason: "Duplicate" }, 409, "admin", "PATCH");
  assert.equal(order.paymentMethod, "WALLET");
  assert.equal(order.delivery.house, "Test house");
  assert.deepEqual(order.history.map(h => h.status), ["PLACED", "CONFIRMED", "PROCESSING", "DELIVERED"]);
  assert.equal(await OrderInventory.countDocuments({ onHand: 0, reserved: 0 }), 2);
  assert.equal(await OrderMovement.countDocuments({ type: "SALE" }), 2);
  assert.deepEqual((await reconcile()).issues, []);
});
