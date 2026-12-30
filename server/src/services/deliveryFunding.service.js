const { Partner } = require("../models/deliveryPartner.model");
const Funding = require("../models/fundingAuthorization.model");
const Transaction = require("../models/transaction.model");
const User = require("../models/user.model");
const { WalletError, activeWallet } = require("./walletPosting.service");

async function partnerWallet(dpId, session, activeOnly = false) {
  const partner = await Partner.findById(dpId).session(session);
  const user = await User.findOne({ _id: dpId, accountType: "delivery_partner" }).session(session);
  if (!partner || !user) throw new WalletError(404, "Delivery partner not found.");
  if (activeOnly && partner.status !== "ACTIVE") throw new WalletError(409, "Partner is not active.");
  return { partner, user, wallet: await activeWallet(user, session) };
}

async function walletView(req, res) {
  const dpId = req.dp?.user._id || req.params.dpId;
  if (!/^[0-9a-f]{24}$/.test(String(dpId))) throw new WalletError(400, "Invalid partner ID.");
  const { wallet, partner } = await partnerWallet(dpId, null);
  res.json({ success: true, partnerCode: partner.partnerCode, walletId: wallet._id, currency: "INR",
    balance: wallet.balance, available: partner.status === "ACTIVE" ? wallet.balance : 0 });
}

async function history(req, res) {
  const dpId = req.dp?.user._id || req.params.dpId;
  if (!/^[0-9a-f]{24}$/.test(String(dpId))) throw new WalletError(400, "Invalid partner ID.");
  const { wallet } = await partnerWallet(dpId, null);
  const filter = { dpId, status: "completed", journaled: true,
    $and: [{ $or: [{ toWallet: wallet._id }, { fromWallet: wallet._id }] }] };
  const { cursor } = req.query;
  if (cursor !== undefined) {
    if (typeof cursor !== "string" || !/^\d{13}:[0-9a-f]{24}$/.test(cursor)) throw new WalletError(400, "Invalid cursor.");
    const [time, id] = cursor.split(":");
    const at = new Date(Number(time));
    filter.$or = [{ createdAt: { $lt: at } }, { createdAt: at, _id: { $lt: id } }];
  }
  const rows = await Transaction.find(filter).select("purpose currency amount status createdAt description fromWallet")
    .sort({ createdAt: -1, _id: -1 }).limit(26).lean();
  const last = rows[24];
  const transactions = rows.slice(0, 25).map(({ fromWallet, ...row }) => ({
    ...row, direction: wallet._id.equals(fromWallet) ? "DEBIT" : "CREDIT",
  }));
  res.json({ success: true, transactions,
    nextCursor: rows.length > 25 ? `${last.createdAt.getTime()}:${last._id}` : null });
}

async function checkFunding(session, wallets, transactions, issues) {
  const dpWallets = new Map(wallets.filter(w => w.ownerType === "delivery_partner").map(w => [String(w.owner), String(w._id)]));
  const partners = await Partner.find().select("_id").session(session).lean();
  const users = await User.find({ accountType: "delivery_partner" }).select("_id").session(session).lean();
  const profiles = new Set(partners.map(p => String(p._id)));
  const identities = new Set(users.map(u => String(u._id)));
  const credits = await Funding.find({ status: "CONSUMED" }).session(session).lean();
  const approvals = new Map(credits.map(c => [String(c._id), c]));
  const initial = new Set();
  const destinations = new Set(dpWallets.values());
  for (const tx of transactions) {
    if (["DP_VENDOR", "DP_COLLECTION"].includes(tx.purpose)) continue;
    if (!tx.dpId && !tx.fundingId && !destinations.has(String(tx.toWallet)) && !destinations.has(String(tx.fromWallet))) continue;
    const approval = approvals.get(String(tx.fundingId));
    const id = String(tx.dpId);
    if (!approval || String(approval.transactionId) !== String(tx._id) || String(approval.dpId) !== id ||
      !approval.decidedBy || String(approval.decidedBy) === String(approval.requestedBy) ||
      String(approval.requestedBy) !== String(tx.createdBy) || tx.amount !== approval.amount ||
      tx.purpose !== approval.purpose || tx.currency !== "INR" || approval.currency !== tx.currency || tx.type !== "wallet_topup" ||
      dpWallets.get(id) !== String(tx.toWallet)) issues.push(`Invalid DP funding ${tx._id}`);
    approvals.delete(String(tx.fundingId));
    if (tx.purpose === "DP_INITIAL") {
      if (initial.has(id)) issues.push(`Duplicate DP opening credit ${id}`);
      initial.add(id);
    }
  }
  for (const id of approvals.keys()) issues.push(`Missing DP funding posting ${id}`);
  for (const id of new Set([...dpWallets.keys(), ...profiles, ...identities])) {
    if (!dpWallets.has(id) || !identities.has(id) || !profiles.has(id) || !initial.has(id)) {
      issues.push(`Incomplete DP provisioning ${id}`);
    }
  }
}

module.exports = { partnerWallet, walletView, history, checkFunding };
