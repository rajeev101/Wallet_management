const test = require("node:test");
const assert = require("node:assert/strict");
const { cp, mkdtemp, rm } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const mongoose = require("mongoose");
const { MongoMemoryServer, MongoMemoryReplSet } = require("mongodb-memory-server");
const Wallet = require("../src/models/wallet.model");
const Transaction = require("../src/models/transaction.model");

const dbName = "wallet_rehearsal";
const options = { autoIndex: false, autoCreate: false, serverSelectionTimeoutMS: 10000 };
const majority = { readConcern: { level: "snapshot" }, writeConcern: { w: "majority" } };

async function snapshot(db) {
  const result = {};
  for (const name of [Wallet.collection.name, Transaction.collection.name]) {
    const collection = db.collection(name);
    result[name] = {
      documents: await collection.find().sort({ _id: 1 }).toArray(),
      indexes: (await collection.indexes()).sort((a, b) => a.name.localeCompare(b.name)),
    };
  }
  return result;
}

test("rehearse standalone to replica set on disposable wallet data", async t => {
  // Never load application configuration or connect to an existing mongod.
  const standalone = await MongoMemoryServer.create({ instance: { storageEngine: "wiredTiger" } });
  const dbPath = standalone.instanceInfo.dbPath;
  const connection = mongoose.createConnection();
  const wallets = connection.model("Wallet", Wallet.schema);
  const transactions = connection.model("Transaction", Transaction.schema);
  const replica = new MongoMemoryReplSet({
    instanceOpts: [{ dbPath }],
    replSet: { count: 1, name: "walletRehearsal", storageEngine: "wiredTiger" },
  });
  const backup = await mkdtemp(join(tmpdir(), "wallet-rehearsal-backup-"));
  const restored = new MongoMemoryServer({ instance: { dbPath: backup, storageEngine: "wiredTiger" } });
  t.after(async () => {
    await connection.close();
    await restored.stop();
    await replica.stop();
    await standalone.stop();
    await rm(backup, { recursive: true, force: true });
  });

  await connection.openUri(standalone.getUri(dbName), options);
  const topology = () => connection.db.admin().command({ hello: 1 });
  assert.equal((await topology()).setName, undefined);
  t.diagnostic(`MongoDB ${(await connection.db.admin().command({ buildInfo: 1 })).version}`);
  await wallets.createIndexes();
  const [buyer, vendor] = await wallets.create([
    { owner: new mongoose.Types.ObjectId(), ownerType: "student", balance: 100 },
    { owner: new mongoose.Types.ObjectId(), ownerType: "vendor", balance: 0 },
  ]);
  await transactions.create({ type: "wallet_topup", toWallet: buyer._id, amount: 100, status: "completed" });
  const before = await snapshot(connection.db);
  assert.ok(before.wallets.indexes.some(index => index.key.owner === 1 && index.unique));
  await assert.rejects(connection.transaction(session =>
    wallets.updateOne({ _id: buyer._id }, { $inc: { balance: -1 } }, { session })
  ), error => (error.originalError ?? error).code === 20);

  // The Windows test runner can terminate mongod before its periodic checkpoint.
  await connection.db.admin().command({ fsync: 1 });
  await connection.close();
  await standalone.stop({ doCleanup: false });
  // Only copy a stopped WiredTiger directory. Keep the pre-conversion copy separate.
  await cp(dbPath, backup, { recursive: true });
  await replica.start();
  await connection.openUri(replica.getUri(dbName), options);
  const primary = await topology();
  assert.equal(primary.setName, "walletRehearsal");
  assert.equal(primary.isWritablePrimary, true);
  assert.deepEqual(await snapshot(connection.db), before);
  t.diagnostic("Standalone rejected transactions; primary preserved all fixture documents and indexes.");

  // Test-only transaction probe, not the application's current payment controller.
  const transfer = (interrupt = false) => connection.transaction(async session => {
    const debit = await wallets.updateOne(
      { _id: buyer._id, balance: { $gte: 80 } }, { $inc: { balance: -80 } }, { session }
    );
    if (!debit.modifiedCount) return false;
    const credit = await wallets.updateOne({ _id: vendor._id }, { $inc: { balance: 80 } }, { session });
    assert.equal(credit.modifiedCount, 1);
    await transactions.create([{
      fromWallet: buyer._id, toWallet: vendor._id, type: "payment", amount: 80, status: "completed",
    }], { session });
    if (interrupt) throw new Error("Injected failure before commit");
    return true;
  }, majority);

  await assert.rejects(transfer(true), /Injected failure before commit/);
  assert.deepEqual(await snapshot(connection.db), before);
  t.diagnostic("Rollback restored both wallets and removed the uncommitted payment.");
  const results = await Promise.all([transfer(), transfer()]);
  assert.equal(results.filter(Boolean).length, 1);
  assert.equal((await wallets.findById(buyer._id)).balance, 20);
  assert.equal((await wallets.findById(vendor._id)).balance, 80);
  assert.equal(await transactions.countDocuments({ type: "payment" }), 1);
  assert.equal(await transactions.countDocuments({ type: "payment", amount: 80, status: "completed",
    fromWallet: buyer._id, toWallet: vendor._id }), 1);
  t.diagnostic("Two concurrent INR 80 attempts against INR 100: one payment, balances 20 and 80.");

  await connection.close();
  await replica.stop();
  await restored.start();
  await connection.openUri(restored.getUri(dbName), options);
  assert.equal((await topology()).setName, undefined);
  assert.deepEqual(await snapshot(connection.db), before);
  t.diagnostic("Cold backup opened as a separate standalone with the exact pre-conversion state.");
});
