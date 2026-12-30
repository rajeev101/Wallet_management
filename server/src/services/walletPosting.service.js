const mongoose = require("mongoose");
const Wallet = require("../models/wallet.model");
const Transaction = require("../models/transaction.model");

const Receipt = mongoose.model("WalletReceipt", new mongoose.Schema({
  _id: String,
  fingerprint: { type: String, required: true },
  response: { type: mongoose.Schema.Types.Mixed, required: true },
}, { timestamps: true }));

// One document contains both legs. The shared amount makes unequal legs impossible.
const Journal = mongoose.model("WalletJournal", new mongoose.Schema({
  _id: String,
  debit: { type: String, required: true, immutable: true },
  credit: { type: String, required: true, immutable: true },
  amount: { type: Number, required: true, min: 0, immutable: true },
  legacyCompleted: { type: Number, immutable: true },
}, { timestamps: { updatedAt: false } }));

const options = { readConcern: { level: "snapshot" }, writeConcern: { w: "majority" }, readPreference: "primary" };
const atomic = work => mongoose.connection.transaction(work, options);

class WalletError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function initializeLedger() {
  await Promise.all([Receipt.init(), Journal.init(), Transaction.init(), Wallet.init()]);
  if (await Journal.exists({ _id: "cutover" })) return;
  await atomic(async session => {
    if (await Journal.exists({ _id: "cutover" }).session(session)) return;
    if (await Journal.exists({}).session(session) || await Receipt.exists({}).session(session)
      || await Transaction.exists({ journaled: true }).session(session)) throw new Error("Missing wallet ledger cutover marker");
    const wallets = await Wallet.find({ balance: { $ne: 0 } }).session(session).lean();
    for (const wallet of wallets) paise(wallet.balance);
    const entries = wallets.map(wallet => ({
      _id: `opening:${wallet._id}`, debit: "opening", credit: String(wallet._id), amount: wallet.balance,
    }));
    const legacyCompleted = await Transaction.countDocuments({ status: "completed" }).session(session);
    entries.push({ _id: "cutover", debit: "opening", credit: "opening", amount: 0, legacyCompleted });
    await Journal.insertMany(entries, { session });
  });
}

async function post(transaction, session) {
  const { amount, fromWallet, toWallet } = transaction;
  if (!Number.isSafeInteger(amount) || amount <= 0 || !toWallet || transaction.status !== "completed"
    || (transaction.type === "payment" ? !fromWallet : transaction.type !== "wallet_topup" || fromWallet)) {
    throw new WalletError(400, "Invalid wallet posting");
  }
  const change = async (id, delta) => {
    const before = await Wallet.findOneAndUpdate({
      _id: id, status: "active",
      balance: { $gte: Math.max(0, -delta), $lte: Number.MAX_SAFE_INTEGER - Math.max(0, delta) },
    }, { $inc: { balance: delta } }, { session, returnDocument: "before" });
    if (!before) throw new WalletError(400, delta < 0 ? "Insufficient wallet balance" : "Wallet unavailable or balance limit exceeded.");
    const balance = before.balance + delta;
    if (paise(balance) !== paise(before.balance) + BigInt(delta) * 100n) {
      throw new WalletError(409, "Wallet balance cannot represent this amount exactly.");
    }
    return balance;
  };
  const payerBalance = fromWallet ? await change(fromWallet, -amount) : null;
  const recipientBalance = await change(toWallet, amount);
  transaction.journaled = true;
  await transaction.save({ session });
  await Journal.create([{
    _id: String(transaction._id), debit: fromWallet ? String(fromWallet) : "funding",
    credit: String(toWallet), amount,
  }], { session });
  return payerBalance ?? recipientBalance;
}

async function execute(actor, key, fingerprint, work) {
  if (typeof key !== "string" || !/^[a-zA-Z0-9_-]{16,100}$/.test(key)) {
    throw new WalletError(400, "A valid idempotency key is required. Please update your app.");
  }
  const id = `${actor}:${key}`;
  const replay = receipt => {
    if (receipt.fingerprint !== fingerprint) throw new WalletError(409, "This request key was already used for a different action.");
    return { response: { ...receipt.response, replayed: true } };
  };
  try {
    return await atomic(async session => {
      const previous = await Receipt.findById(id).session(session).lean();
      if (previous) return replay(previous);
      if (!await Journal.exists({ _id: "cutover" }).session(session)) throw new WalletError(503, "Wallet ledger is not initialized.");
      // Claim before touching balances; competing identical commands must replay even if funds are now spent.
      await Receipt.create([{ _id: id, fingerprint, response: { pending: true } }], { session });
      const result = await work(session);
      await Receipt.updateOne({ _id: id }, { $set: { response: result.response } }, { session });
      return result;
    });
  } catch (error) {
    if (error.code === 11000) {
      const previous = await Receipt.findById(id).readConcern("majority").lean();
      if (previous) return replay(previous);
    }
    throw error;
  }
}

async function reconcile() {
  return atomic(async session => {
    const wallets = await Wallet.find().session(session).lean();
    const balances = new Map(wallets.map(w => [String(w._id), 0n]));
    const transactions = await Transaction.find({ journaled: true })
      .select("amount type status fromWallet toWallet dpId purpose fundingId createdBy currency orderId assignmentId merchantId attemptId")
      .session(session).lean();
    const missing = new Map(transactions.map(t => [String(t._id), t]));
    const issues = [];
    const legacyCompleted = await Transaction.countDocuments({ status: "completed", journaled: { $ne: true } }).session(session);
    let initialized = false;
    for await (const entry of Journal.find().session(session).lean().cursor()) {
      const { _id, debit, credit, amount } = entry;
      if (_id === "cutover") {
        initialized = amount === 0 && debit === "opening" && credit === "opening";
        if (entry.legacyCompleted !== legacyCompleted) issues.push("Unjournaled completed transaction count changed");
        continue;
      }
      if (_id.startsWith("opening:")) {
        if (_id !== `opening:${credit}` || debit !== "opening") issues.push(`Invalid opening ${_id}`);
      } else {
        const tx = missing.get(_id);
        if (!tx || tx.status !== "completed" || tx.amount !== amount || !Number.isSafeInteger(amount) || amount <= 0
          || String(tx.toWallet) !== credit || (tx.type === "payment" ? String(tx.fromWallet) !== debit
            : tx.type !== "wallet_topup" || tx.fromWallet || debit !== "funding")) issues.push(`Posting mismatch ${_id}`);
        missing.delete(_id);
      }
      if (!balances.has(credit) || (!["funding", "opening"].includes(debit) && !balances.has(debit))) {
        issues.push(`Unknown wallet ${_id}`);
        continue;
      }
      const units = paise(amount);
      balances.set(credit, balances.get(credit) + units);
      if (balances.has(debit)) balances.set(debit, balances.get(debit) - units);
    }
    if (!initialized) issues.push("Missing ledger cutover");
    for (const id of missing.keys()) issues.push(`Missing posting ${id}`);
    const receipts = new Set();
    for await (const receipt of Receipt.find({ "response.transaction.status": "completed" })
      .select("response.transaction._id").session(session).lean().cursor()) {
      const id = String(receipt.response.transaction._id);
      if (receipts.has(id)) issues.push(`Duplicate posting receipt ${id}`);
      receipts.add(id);
    }
    for (const tx of transactions) {
      if (!receipts.delete(String(tx._id))) issues.push(`Missing receipt ${tx._id}`);
    }
    for (const id of receipts) issues.push(`Orphan receipt ${id}`);
    for (const w of wallets) {
      if (balances.get(String(w._id)) !== paise(w.balance)) issues.push(`Balance mismatch ${w._id}`);
    }
    await require("./deliveryFunding.service").checkFunding(session, wallets, transactions, issues);
    await require("./reconcilePurchases")(session, wallets, transactions, issues);
    return { wallets: wallets.length, postings: transactions.length, issues };
  });
}

// Preserve fractional opening balances without accumulating floating-point rounding errors.
function paise(value) {
  if (!Number.isFinite(value) || value < 0 || value > Number.MAX_SAFE_INTEGER) throw new Error("Invalid wallet value");
  const [whole, fraction = ""] = String(value).split(".");
  if (fraction.length > 2) {
    const rounded = Math.round(value * 100);
    if (!Number.isSafeInteger(rounded) || Math.abs(value - rounded / 100) > 1e-8) throw new Error("Unsupported fractional wallet value");
    return BigInt(rounded);
  }
  return BigInt(whole) * 100n + BigInt(fraction.padEnd(2, "0"));
}

async function activeWallet(user, session) {
  const wallet = await Wallet.findOne({ owner: user._id, ownerType: user.accountType, status: "active" }).session(session);
  if (!wallet) throw new WalletError(409, "Active wallet not found");
  return wallet;
}

async function command(req, res, fields, work, status = 200) {
  try {
    const { response, notify } = await execute(req.user.userId, req.body?.idempotencyKey, JSON.stringify(fields), work);
    if (notify) {
      try { await notify(); }
      catch (error) { console.error("Wallet notification failed:", error.name); }
    }
    return res.status(status).json({ success: true, ...response });
  } catch (error) {
    if (error instanceof WalletError) return res.status(error.status).json({ success: false, message: error.message });
    console.error("Wallet command failed:", error.name, error.code);
    return res.status(503).json({ success: false, message: "Wallet action not confirmed. Retry with the same request key." });
  }
}

async function verifyTransfer(transaction, session) {
  const posted = await Journal.exists({
    _id: String(transaction._id), debit: String(transaction.fromWallet),
    credit: String(transaction.toWallet), amount: transaction.amount,
  }).session(session);
  if (!posted) throw new WalletError(409, "Payment posting could not be verified.");
}

module.exports = { WalletError, atomic, command, execute, activeWallet, initializeLedger, post, reconcile, verifyTransfer };
