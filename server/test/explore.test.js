const test = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");
const { MongoMemoryReplSet } = require("mongodb-memory-server");
const { PNG } = require("pngjs");
const { randomUUID } = require("node:crypto");
const email = require.resolve("../src/services/email.service");
require.cache[email] = { loaded: true, exports: {} };
const app = require("../src/app");
const seed = require("../src/seeds/explore");
const User = require("../src/models/user.model");
const generateToken = require("../src/utils/generateToken");

test("Explore catalogue and admin changes", async t => {
  process.env.JWT_SECRET = randomUUID();
  const db = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  let server;
  t.after(async () => {
    if (server) await new Promise(resolve => server.close(resolve));
    await mongoose.disconnect();
    await db.stop();
  });
  await mongoose.connect(db.getUri(), { dbName: "explore-test" });
  await seed();
  server = app.listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  const url = `http://127.0.0.1:${server.address().port}/api/v1`;
  const tokens = {};
  for (const accountType of ["student", "customer", "admin"]) {
    const user = await User.create({ name: "Test", email: `${accountType}@example.test`, password: randomUUID(),
      accountType, student_id: "ST001", samagra_id: "12345678" });
    tokens[accountType] = generateToken(user._id, { authVersion: 0 });
  }
  const request = async (role, path, status, body) => {
    const png = Buffer.isBuffer(body);
    const res = await fetch(url + path, {
      method: png ? "POST" : body ? "PATCH" : "GET",
      headers: { ...(role && { Authorization: `Bearer ${tokens[role]}` }), "Content-Type": png ? "image/png" : "application/json" },
      body: png ? body : JSON.stringify(body),
    });
    const data = await res.json();
    assert.equal(res.status, status, JSON.stringify(data));
    return data;
  };
  const admin = "/admin/explore/categories";
  const mobile = "/explore/categories?channel=mobile";
  const web = "/explore/categories?channel=web";
  await request(null, mobile, 401);
  await request("student", admin, 403);
  await request("admin", mobile, 403);
  await request("student", "/explore/categories?channel=invalid", 400);
  const { categories, orderHistoryAvailable } = await request("customer", mobile, 200);
  assert.equal(orderHistoryAvailable, true);
  assert.deepEqual(categories.map(c => c.code), ["store", "order", "services", "rent", "book-my-table", "event-booking"]);
  assert.ok(categories.every(c => !c.active && !("revision" in c)));
  const edit = { reason: "Test launch", revision: 1 };
  await request("student", `${admin}/rent`, 403, edit);
  await request("admin", `${admin}/rent`, 409, { ...edit, active: true });
  await request("admin", `${admin}/rent`, 400, { ...edit, visibleWeb: "false" });
  await request("admin", `${admin}/rent`, 400, { ...edit, code: "store" });
  await request("admin", "/admin/explore/artwork", 400, Buffer.from("not an image"));
  const png = PNG.sync.write(new PNG({ width: 2, height: 2, fill: true }));
  const { imageKey } = await request("admin", "/admin/explore/artwork", 200, png);
  const image = await fetch(`${url}/explore/artwork/${imageKey}`);
  assert.equal(image.headers.get("content-type"), "image/png");
  assert.equal(PNG.sync.read(Buffer.from(await image.arrayBuffer())).width, 2);
  await request("admin", `${admin}/rent`, 200, { ...edit, imageKey, displayName: "Rentals", visibleMobile: false, sortOrder: 1 });
  await request("admin", `${admin}/rent`, 409, { ...edit, visibleWeb: false });
  await seed();
  assert.equal((await request("admin", admin, 200)).categories.length, 6);
  assert.equal((await request("student", mobile, 200)).categories.length, 5);
  const first = (await request("customer", web, 200)).categories[0];
  assert.equal(first.displayName, "Rentals");
  assert.equal(first.imageKey, imageKey);
  assert.equal(await mongoose.model("AuditEvent").countDocuments({ action: "edit" }), 1);
});
