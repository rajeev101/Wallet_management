const test = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");
const { MongoMemoryReplSet } = require("mongodb-memory-server");
const { randomUUID } = require("node:crypto");
const { PNG } = require("pngjs");
const { once } = require("node:events");
const seedExplore = require("../src/seeds/explore");
const seedOrder = require("../src/seeds/order");
const ExploreCategory = require("../src/models/exploreCategory.model");
const { OrderCategory, OrderProduct, OrderVariant, OrderInventory, OrderMovement, OrderPolicy } =
  require("../src/models/orderCatalog.model");

test("Order catalogue foundation on a disposable replica", async t => {
  const replica = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  t.after(async () => {
    await mongoose.disconnect();
    await replica.stop();
  });
  await mongoose.connect(replica.getUri("order_test"));
  await assert.rejects(seedOrder(), /Missing Explore/);
  await seedExplore();
  assert.equal(await seedOrder(), 4);
  const parent = await ExploreCategory.findOne({ code: "order" });
  const categories = await OrderCategory.find({ parentId: parent._id }).sort("sortOrder");
  assert.deepEqual(categories.map(c => [c.name, c.sortOrder]), [
    ["Morning Nasta", 10], ["Vegetables", 20], ["Fruits", 30], ["Daily Needs", 40],
  ]);
  assert.equal(parent.active, false);
  assert.equal(await OrderPolicy.countDocuments(), 0);
  const fruit = categories[2];
  const stale = await OrderCategory.findById(fruit._id);
  fruit.name = "Fresh Fruits";
  await fruit.save();
  stale.name = "Stale edit";
  await assert.rejects(stale.save(), { name: "VersionError" });
  assert.equal(await seedOrder(), 0);
  assert.deepEqual((await OrderCategory.findById(fruit._id)).toObject(), fruit.toObject());
  await assert.rejects(OrderCategory.create({ parentId: parent._id, code: "FRUITS", name: "Other", icon: "apple" }), { code: 11000 });

  const updatedBy = new mongoose.Types.ObjectId();
  const product = await OrderProduct.create({ categoryId: fruit._id, code: "apple", name: "Apple", updatedBy });
  const image = { imageKey: "a".repeat(64), position: 0, alt: "Apple" };
  product.images = [image, { ...image, position: 1 }];
  await assert.rejects(product.validate(), /distinct/);
  product.images = [image];
  product.status = "ACTIVE";
  await assert.rejects(product.validate(), /active pack/);

  const pack = { productId: product._id, sku: "apple-1kg", unit: "kg", packSize: 1, price: 100, updatedBy, active: true };
  for (const price of [0, -1, 1.5, "1.0", Number.MAX_SAFE_INTEGER + 1]) {
    await assert.rejects(new OrderVariant({ ...pack, price }).validate(), /price/);
  }
  const variant = await OrderVariant.createWithInventory(pack);
  assert.equal(variant.unit, "g");
  assert.equal(variant.packSize, 1000);
  await assert.rejects(OrderVariant.createWithInventory({ ...pack, sku: "different", unit: "g", packSize: 1000 }), { code: 11000 });
  await product.save();
  variant.price = 110;
  await variant.save();
  assert.equal(variant.priceVersion, 2);
  const inventory = await OrderInventory.findOne({ variantId: variant._id });
  assert.equal(inventory.available, 0);
  inventory.reserved = 1;
  await assert.rejects(inventory.save(), /exceed/);
  const movement = { inventoryId: inventory._id, type: "RECEIVE", sequence: 1, operationKey: "receipt-1",
    deltaOnHand: 3, deltaReserved: 0, deltaSold: 0, after: { onHand: 3 }, reason: "Fixture" };
  const entry = await OrderMovement.create(movement);
  await assert.rejects(OrderMovement.create({ ...movement, sequence: 2 }), { code: 11000 });
  await assert.rejects(OrderMovement.create({ ...movement, operationKey: "other" }), { code: 11000 });
  await assert.rejects(entry.deleteOne(), /append-only/);
  await assert.rejects(OrderMovement.updateOne({}, { reason: "edited" }), /append-only/);

  const policy = new OrderPolicy({ parentId: parent._id, merchantId: new mongoose.Types.ObjectId(), updatedBy,
    quoteSeconds: 300, zones: [
      { code: "north", pincodes: ["123456"], fee: 0 }, { code: "south", pincodes: ["123456"], fee: 5 },
    ] });
  await assert.rejects(policy.save(), /unique/);
  policy.zones[1].pincodes = ["123457"];
  await policy.save();
  assert.equal(policy.acceptingOrders, false);

  await t.test("admin API protects activation, versioned edits and atomic stock history", async t => {
    process.env.JWT_SECRET = randomUUID();
    require.cache[require.resolve("../src/services/email.service")] = { loaded: true, exports: {} };
    const app = require("../src/app");
    const User = require("../src/models/user.model");
    const generateToken = require("../src/utils/generateToken");
    const { AuditEvent } = require("../src/models/catalogSupport.model");
    await AuditEvent.init();
    const server = app.listen(0, "127.0.0.1");
    t.after(() => new Promise(resolve => server.close(resolve)));
    await once(server, "listening");
    const tokens = {};
    for (const accountType of ["admin", "student", "customer"]) {
      const user = await User.create({ name: "Test", email: `${accountType}@example.test`, password: randomUUID(), accountType, student_id: "S001", samagra_id: "00000001" });
      tokens[accountType] = generateToken(user._id, { authVersion: 0 });
    }
    async function request(path, body, method = body ? "POST" : "GET", role = "admin") {
      const png = Buffer.isBuffer(body);
      const response = await fetch(`http://127.0.0.1:${server.address().port}/api/v1/admin/${path}`, {
        method, headers: { Authorization: `Bearer ${tokens[role]}`, "Content-Type": png ? "image/png" : "application/json" },
        body: png ? body : JSON.stringify(body),
      });
      return { status: response.status, ...await response.json() };
    }
    const save = async (path, fields, method = "POST", expected = method === "POST" ? 201 : 200) => {
      const result = await request(`order/${path}`, { reason: "Test", ...fields }, method);
      assert.equal(result.status, expected, result.message);
      return result.record;
    };
    assert.equal((await request("order/products", undefined, "GET", "student")).status, 403);
    const cat = await save("categories", { name: "Bakery", code: "bakery", icon: "bread" });
    await save(`categories/${cat._id}`, { version: cat.version, active: true }, "PATCH");
    await save(`categories/${cat._id}`, { version: cat.version, name: "Stale" }, "PATCH", 409);
    const product = await save("products", { categoryId: cat._id, name: "Bread", code: "bread" });
    const path = `products/${product._id}`;
    await save(path, { status: "ACTIVE", version: product.version }, "PATCH", 400);
    const pack = await save(`${path}/variants`, { price: 20, unit: "piece", packSize: 1, sku: "bread-1", active: true });
    const png = PNG.sync.write(new PNG({ width: 2, height: 2, fill: true }));
    const { imageKey } = await request("explore/artwork", png);
    const current = (await request(`order/${path}`)).product;
    const active = await save(path, { version: current.version, status: "ACTIVE", images: [{ imageKey, alt: "Bread", position: 0 }] }, "PATCH");
    assert.equal(active.status, "ACTIVE");
    await save(`variants/${pack._id}`, { version: pack.version, active: false }, "PATCH", 409);
    const edited = await save(`variants/${pack._id}`, { version: pack.version, price: 25 }, "PATCH");
    assert.equal(edited.priceVersion, 2);
    const stock = `order/inventory/${pack._id}`;
    const adjust = data => request(`${stock}/adjustments`, { reason: "Delivery", type: "RECEIVE", delta: 4, version: 0, operationKey: randomUUID(), ...data });
    const key = randomUUID();
    const race = await Promise.all([adjust({ operationKey: key }), adjust({ operationKey: key })]);
    assert.deepEqual(race.map(r => r.status), [200, 200]);
    assert.equal(race.filter(r => r.replayed).length, 1);
    assert.equal((await adjust({ operationKey: key, delta: 5 })).status, 409);
    assert.equal((await adjust({})).status, 409);
    assert.equal((await adjust({ version: 1, type: "LOSS", delta: -5 })).status, 400);
    const failure = t.mock.method(AuditEvent, "create", async () => { throw new Error("Forced audit failure"); });
    assert.equal((await adjust({ version: 1 })).status, 503);
    failure.mock.restore();
    assert.equal((await adjust({ version: 1, type: "PAUSE", delta: 0 })).status, 200);
    const history = await request(`${stock}/movements`);
    assert.deepEqual(history.movements.map(m => m.type), ["PAUSE", "RECEIVE"]);
    const inventory = (await request("order/inventory")).inventory.find(row => row.variantId === pack._id);
    assert.equal(inventory.onHand, 4);
    assert.equal(inventory.salesPaused, true);
    assert.equal(await AuditEvent.countDocuments({ targetId: inventory._id }), 2);
    await t.test("buyer visibility, saved cart, price review and concurrent changes", async () => {
      const Cart = require("../src/models/cart.model");
      await Cart.init();
      const buyer = async (path, method = "GET", body, expected = 200, role = "student") => {
        const response = await fetch(`http://127.0.0.1:${server.address().port}/api/v1/order/${path}`, {
          method, headers: { Authorization: `Bearer ${tokens[role]}`, "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
        const result = await response.json();
        if (expected) assert.equal(response.status, expected, result.message);
        return { ...result, status: response.status };
      };
      const item = `cart/items/${pack._id}`;
      const add = { version: 0, quantity: 2, priceVersion: edited.priceVersion };
      await buyer("categories", "GET", undefined, 403);
      const enable = await request("explore/categories/order", { revision: parent.revision, active: true, reason: "Browse" }, "PATCH");
      assert.equal(enable.status, 200);
      await buyer("categories", "GET", undefined, 403, "admin");
      assert.deepEqual((await buyer("categories")).categories.map(c => c.code), ["bakery"]);
      await buyer("products/apple", "GET", undefined, 404);
      const page = await buyer("products?category=bakery");
      assert.equal(page.products[0].variants[0].available, 0);
      await buyer(item, "PUT", add, 409);
      assert.equal((await adjust({ version: 2, type: "RESUME", delta: 0 })).status, 200);
      const detail = (await buyer("products/bread")).product;
      assert.equal(detail.variants[0].available, 4);
      assert.equal(detail.images[0].imageKey, imageKey);
      for (const quantity of [0, -1, 1.5, 100, "1"]) await buyer(item, "PUT", { ...add, quantity }, 400);
      await buyer(item, "PUT", { ...add, quantity: 5 }, 409);
      const race = await Promise.all([1, 2].map(() => buyer(item, "PUT", { ...add, price: 1 }, null)));
      assert.deepEqual(race.map(r => r.status).sort(), [200, 409]);
      const saved = await buyer("cart");
      assert.equal(saved.version, 1);
      assert.equal(saved.subtotal, 50);
      assert.equal((await buyer("cart", "GET", undefined, 200, "customer")).items.length, 0);
      assert.equal((await OrderInventory.findById(inventory._id)).reserved, 0);
      const repriced = await save(`variants/${pack._id}`, { version: edited.version, price: 30 }, "PATCH");
      const changed = await buyer("cart");
      assert.equal(changed.items[0].priceChanged, true);
      assert.equal(changed.items[0].seenPrice, 25);
      assert.equal(changed.subtotal, 60);
      await buyer(item, "PUT", { ...add, version: 1 }, 409);
      const accepted = await buyer(item, "PUT", { ...add, version: 1, priceVersion: repriced.priceVersion });
      assert.equal(accepted.items[0].priceChanged, false);
      assert.equal((await adjust({ version: 3, type: "LOSS", delta: -3 })).status, 200);
      const limited = await buyer("cart");
      assert.equal(limited.items[0].unavailable, true);
      assert.equal(limited.subtotal, 0);
      const removed = await buyer(item, "DELETE", { version: 2 });
      assert.equal(removed.items.length, 0);
      await buyer(item, "PUT", { version: 3, priceVersion: repriced.priceVersion, quantity: 1 });
      await buyer("cart", "DELETE", { version: 3 }, 409);
      assert.equal((await buyer("cart", "DELETE", { version: 4 })).version, 5);
      assert.equal((await buyer("cart")).items.length, 0);
      assert.equal(await Cart.countDocuments(), 1);
    });
    await save(path, { version: (await request(`order/${path}`)).product.version, status: "INACTIVE" }, "PATCH");
  });
});
