const router = require("express").Router();
const reviewer = require("express").Router();
const crypto = require("node:crypto");
const bcrypt = require("bcryptjs");
const { rateLimit } = require("express-rate-limit");
const { Partner, Grant } = require("../models/deliveryPartner.model");
const Funding = require("../models/fundingAuthorization.model");
const User = require("../models/user.model");
const Wallet = require("../models/wallet.model");
const Transaction = require("../models/transaction.model");
const { AuditEvent } = require("../models/catalogSupport.model");
const { atomic, execute, post, WalletError } = require("../services/walletPosting.service");
const { digest } = require("../services/deviceBinding.service");
const { partnerWallet, walletView, history } = require("../services/deliveryFunding.service");
const transporter = require("../services/email.service");
const { parseWholeAmount, validationError } = require("../../../shared/validation.mjs");

const maxCredit = parseWholeAmount(process.env.DP_MAX_CREDIT_INR);
const dailyLimit = parseWholeAmount(process.env.DP_DAILY_CREDIT_INR);
if (maxCredit > dailyLimit) throw new Error("DP_MAX_CREDIT_INR exceeds DP_DAILY_CREDIT_INR");

const scope = permission => async (req, res, next) => {
  res.set("Cache-Control", "private, no-store");
  if (!await User.exists({ _id: req.admin._id, accountType: "admin", dpAdminScopes: permission })) {
    throw new WalletError(403, "Delivery finance permission required.");
  }
  next();
};
const requireId = id => {
  if (typeof id !== "string" || !/^[a-f0-9]{24}$/.test(id)) throw new WalletError(400, "Invalid identifier.");
  return id;
};
function text(value, max) {
  if (typeof value !== "string" || !value.trim() || value.length > max || /[\r\n]/.test(value)) {
    throw new WalletError(400, "Invalid or missing funding details.");
  }
  return value.trim();
}
async function audit(actor, funding, action, session) {
  await AuditEvent.create([{
    actor, action, targetType: "FundingAuthorization", targetId: funding._id,
    revision: funding.version, changes: { status: funding.status, amount: funding.amount,
      dpId: funding.dpId, transactionId: funding.transactionId },
  }], { session });
}

const path = "/dp/funding-authorizations";
const approvalRoles = ["admin", "dp_reviewer"];
reviewer.use(async (req, res, next) => {
  res.set("Cache-Control", "private, no-store");
  if (!await User.exists({ _id: req.admin._id, accountType: "dp_reviewer", dpAdminScopes: "approve" })) {
    throw new WalletError(403, "Funding approval permission required.");
  }
  next();
});
reviewer.get("/dp/access", (req, res) => {
  res.json({ actor: req.admin._id, scopes: ["approve"], funding: true, reviewOnly: true });
});
router.post(path, scope("fund"), async (req, res) => {
  const body = req.body || {};
  const amountError = validationError(parseWholeAmount, body.amount);
  if (amountError) throw new WalletError(400, amountError);
  const amount = parseWholeAmount(body.amount);
  if (amount > maxCredit) throw new WalletError(409, "Credit exceeds the configured limit.");
  const sourceRef = text(body.sourceRef, 100).toUpperCase();
  const reason = text(body.reason, 300);
  const purpose = body.purpose;
  let recipient, dpId;
  if (purpose === "DP_INITIAL") {
    const { name, email, phone, partnerCode } = body.recipient || {};
    recipient = { name: text(name, 100), email: text(email, 254).toLowerCase(),
      phone: text(phone, 16), partnerCode: text(partnerCode, 40).toUpperCase() };
    if (!/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(recipient.email) ||
      !/^\+[1-9]\d{7,14}$/.test(recipient.phone) || !/^[A-Z0-9_-]+$/.test(recipient.partnerCode)) {
      throw new WalletError(400, "Invalid partner email, international phone number or partner code.");
    }
  } else if (purpose === "DP_ADDITIONAL") {
    dpId = requireId(body.dpId);
  } else throw new WalletError(400, "Invalid funding purpose.");
  const funding = await atomic(async session => {
    if (dpId) await partnerWallet(dpId, session, true);
    const [created] = await Funding.create([{
      sourceRef, purpose, amount, currency: "INR", reason, recipient, dpId, requestedBy: req.admin._id,
      expiresAt: new Date(Date.now() + 86400000),
    }], { session });
    await audit(req.admin._id, created, "DP_FUNDING_REQUESTED", session);
    return created;
  });
  res.status(201).json({ success: true, funding });
});

async function listRequests(req, res) {
  const { sourceRef, status = "REQUESTED", before } = req.query;
  const restricted = req.user.accountType === "dp_reviewer";
  if (restricted && (sourceRef !== undefined || status !== "REQUESTED")) {
    throw new WalletError(403, "Only pending requests are available for review.");
  }
  if (!["REQUESTED", "APPROVED", "REJECTED", "CONSUMED"].includes(status)) {
    throw new WalletError(400, "Invalid approval status.");
  }
  const filter = sourceRef !== undefined ? { sourceRef: text(sourceRef, 100).toUpperCase() } : { status };
  if (restricted) {
    filter.expiresAt = { $gt: new Date() };
    filter.requestedBy = { $ne: req.admin._id };
  }
  if (before !== undefined) filter._id = { $lt: requireId(before) };
  const rows = await Funding.find(filter).sort({ _id: -1 }).limit(26).lean();
  res.json({ success: true, requests: rows.slice(0, 25), nextBefore: rows.length > 25 ? rows[24]._id : null });
}
router.get(path, scope("read"), listRequests);
reviewer.get(path, listRequests);

router.get(`${path}/:id`, scope("read"), async (req, res) => {
  const funding = await Funding.findById(requireId(req.params.id));
  if (!funding) throw new WalletError(404, "Funding request not found.");
  res.json({ success: true, funding });
});

for (const [action, status] of [["approve", "APPROVED"], ["reject", "REJECTED"]]) {
  const decide = async (req, res) => {
    const id = requireId(req.params.id);
    const reason = text(req.body?.reason, 300);
    const funding = await atomic(async session => {
      if (!await User.exists({ _id: req.admin._id, accountType: req.user.accountType, dpAdminScopes: "approve" }).session(session)) {
        throw new WalletError(403, "Funding approval permission required.");
      }
      const current = await Funding.findById(id).session(session);
      if (!current) throw new WalletError(404, "Funding request not found.");
      if (current.requestedBy.equals(req.admin._id)) throw new WalletError(403, "A different admin must review funding.");
      if (current.status !== "REQUESTED" || current.expiresAt <= new Date()) throw new WalletError(409, "Funding request no longer open.");
      current.status = status;
      current.decidedBy = req.admin._id;
      current.decidedAt = new Date();
      current.decisionReason = reason;
      await current.save({ session });
      await audit(req.admin._id, current, `DP_FUNDING_${status}`, session);
      return current;
    });
    res.json({ success: true, funding });
  };
  router.post(`${path}/:id/${action}`, scope("approve"), decide);
  reviewer.post(`${path}/:id/${action}`, decide);
}

async function invitation(user, session, kind = "ENROLL") {
  const secret = crypto.randomBytes(32).toString("hex");
  await Grant.updateMany({ dpId: user._id, kind: { $in: ["ENROLL", "RESET"] }, state: "ISSUED" },
    { $set: { state: "REVOKED", revokedAt: new Date() } }, { session });
  await Grant.create([{
    kind, dpId: user._id, secretDigest: digest(secret), familyId: crypto.randomUUID(),
    expiresAt: new Date(Date.now() + 30 * 60000), authVersion: user.authVersion,
  }], { session });
  return async () => {
    try {
      await transporter.sendMail({
        from: process.env.EMAIL_USER, to: { address: user.email, name: user.name },
        subject: "MA-PA delivery partner enrollment",
        text: `Enter this private code in the MA-PA delivery partner app within 30 minutes: ${secret}`,
      });
      return "SENT";
    } catch (error) {
      console.error("Partner invitation delivery failed:", error.name, error.code);
      return "DELIVERY_FAILED";
    }
  };
}

async function credit(req, res) {
  const fundingId = requireId(req.body?.fundingId);
  const dpId = req.params.dpId ? requireId(req.params.dpId) : null;
  const purpose = dpId ? "DP_ADDITIONAL" : "DP_INITIAL";
  const actor = req.admin._id;
  const password = dpId ? undefined : await bcrypt.hash(crypto.randomBytes(32).toString("hex"), 12);
  const { response, notify } = await execute(String(actor), req.body.idempotencyKey,
    JSON.stringify([purpose, fundingId, dpId]), async session => {
      const funding = await Funding.findOne({
        _id: fundingId, requestedBy: actor, purpose, status: "APPROVED", expiresAt: { $gt: new Date() },
        ...(dpId ? { dpId } : {}),
      }).session(session);
      if (!funding || !funding.decidedBy || funding.decidedBy.equals(actor) || funding.amount > maxCredit ||
        !await User.exists({ _id: funding.decidedBy, accountType: { $in: approvalRoles }, dpAdminScopes: "approve" }).session(session) ||
        !await User.exists({ _id: actor, accountType: "admin", dpAdminScopes: "fund" }).session(session)) {
        throw new WalletError(409, "An unconsumed, independently approved funding request is required.");
      }
      let user, wallet, notify;
      if (!dpId) {
        const { name, email, phone, partnerCode } = funding.recipient;
        [user] = await User.create([{ name, email, phone, password, accountType: "delivery_partner" }], { session });
        await Partner.create([{ _id: user._id, partnerCode, createdBy: actor }], { session });
        [wallet] = await Wallet.create([{ owner: user._id, ownerType: user.accountType }], { session });
        notify = await invitation(user, session);
      } else {
        ({ user, wallet } = await partnerWallet(dpId, session, true));
      }
      const transaction = new Transaction({
        amount: funding.amount, type: "wallet_topup", status: "completed", createdBy: actor,
        purpose, fundingId, dpId: user._id, currency: "INR", toWallet: wallet._id,
      });
      const balance = await post(transaction, session);
      // The wallet write serializes competing credits before checking the daily cap.
      const start = new Date(transaction.createdAt);
      start.setUTCHours(0, 0, 0, 0);
      const [totals] = await Transaction.aggregate([
        { $match: { dpId: user._id, type: "wallet_topup", status: "completed", createdAt: { $gte: start } } },
        { $group: { _id: null, total: { $sum: "$amount" } } },
      ]).session(session);
      if (!totals || totals.total > dailyLimit) throw new WalletError(409, "Daily partner funding limit exceeded.");
      funding.status = "CONSUMED";
      funding.dpId = user._id;
      funding.transactionId = transaction._id;
      await funding.save({ session });
      await audit(actor, funding, purpose, session);
      if (process.env.DP_ASSIGNMENT === "true") {
        const eventKey = `delivery-credit:${transaction._id}:${user._id}`;
        await require("../models/notification.model").create([{
          recipient: user._id, eventKey, type: "delivery", text: "Your partner wallet was credited. Check your transaction history.",
        }], { session });
        if (process.env.DP_NOTIFY === "true") {
          await require("../models/pushDelivery.model").create([{
            eventKey, recipient: user._id, transactionId: transaction._id, partnerApp: true,
            title: "MA-PA delivery", body: "Open the app for a wallet update.",
          }], { session });
        }
      }
      return { response: { dpId: user._id, walletId: wallet._id, balance, transaction: transaction.toObject() }, notify };
    });
  const invitationStatus = notify ? await notify() : undefined;
  res.status(response.replayed ? 200 : 201).json({ success: true, ...response, invitationStatus });
}

const partners = "/delivery-partners";
router.get(partners, scope("read"), async (req, res) => {
  const filter = {};
  if (req.query.before !== undefined) filter._id = { $lt: requireId(req.query.before) };
  if (req.query.code !== undefined) filter.partnerCode = text(req.query.code, 40).toUpperCase();
  const rows = await Partner.find(filter).select("partnerCode status availability version").sort({ _id: -1 }).limit(26)
    .populate("_id", "name email phone").lean();
  res.json({ partners: rows.slice(0, 25).map(({ _id, ...partner }) => ({ ...partner, user: _id })), more: rows.length > 25 });
});
router.post(`${partners}/:dpId/access`, scope("manage"), async (req, res) => {
  const id = requireId(req.params.dpId);
  const { action, expectedVersion } = req.body || {};
  const reason = text(req.body?.reason, 250);
  const targets = new Map([["suspend", "SUSPENDED"], ["deactivate", "INACTIVE"], ["reactivate", "ACTIVE"], ["reset", "INVITED"]]);
  if (!targets.has(action) || !Number.isSafeInteger(expectedVersion) || expectedVersion < 0) {
    throw new WalletError(400, "Invalid access change or partner version.");
  }
  const notify = await atomic(async session => {
    const { partner, user } = await partnerWallet(id, session);
    const allowed = action === "reactivate" ? ["SUSPENDED", "INACTIVE"] : ["ACTIVE"];
    if (partner.version !== expectedVersion || !allowed.includes(partner.status)) {
      throw new WalletError(409, "Partner status changed. Reload the account.");
    }
    if (partner.availability === "BUSY" && ["reset", "deactivate"].includes(action)) {
      throw new WalletError(409, "Resolve the active assignment first. Suspend access if necessary.");
    }
    partner.status = targets.get(action);
    if (partner.availability !== "BUSY") partner.availability = "OFF_DUTY";
    user.authVersion += 1;
    if (action === "reset") user.deviceBinding = null;
    await user.save({ session });
    await partner.save({ session });
    await Grant.updateMany({ dpId: id, state: "ISSUED" }, { $set: { state: "REVOKED", revokedAt: new Date() } }, { session });
    await AuditEvent.create([{ actor: req.admin._id, targetType: "DeliveryPartner", targetId: id,
      action: `DP_${action.toUpperCase()}`, reason, revision: partner.version, changes: { status: partner.status } }], { session });
    if (action === "reset") return invitation(user, session, "RESET");
  });
  res.json({ success: true, invitationStatus: notify ? await notify() : undefined });
});
router.post(partners, scope("fund"), credit);
router.post(`${partners}/:dpId/credits`, scope("fund"), credit);
router.get(`${partners}/:dpId/wallet`, scope("read"), walletView);
router.get(`${partners}/:dpId/transactions`, scope("read"), history);
router.post(`${partners}/:dpId/invitation`, scope("fund"), rateLimit({
  windowMs: 3600000, limit: 5, keyGenerator: req => String(req.admin._id),
}), async (req, res) => {
  const notify = await atomic(async session => {
    const { partner, user } = await partnerWallet(requireId(req.params.dpId), session);
    if (partner.status !== "INVITED") throw new WalletError(409, "Partner is not awaiting enrollment.");
    const funding = await Funding.findOne({ dpId: user._id, purpose: "DP_INITIAL", status: "CONSUMED" }).session(session);
    if (!funding) throw new WalletError(409, "Initial funding missing.");
    await audit(req.admin._id, funding, "DP_INVITATION_REISSUED", session);
    return invitation(user, session);
  });
  const invitationStatus = await notify();
  res.status(invitationStatus === "SENT" ? 200 : 502).json({ success: invitationStatus === "SENT", invitationStatus });
});

function fundingError(error, req, res, next) {
  if (error instanceof WalletError) return res.status(error.status).json({ success: false, message: error.message });
  if (error.code === 11000) return res.status(409).json({ success: false, message: "Duplicate partner identity or funding reference." });
  console.error("Delivery funding failed:", error.name, error.code, Object.keys(error.errors || {}));
  res.status(503).json({ success: false, message: "Funding outcome unavailable. Check authorization and retry with the same key." });
}
router.use(fundingError);
reviewer.use((req, res) => res.status(403).json({ message: "Funding review only." }));
reviewer.use(fundingError);

module.exports = router;
module.exports.reviewer = reviewer;
