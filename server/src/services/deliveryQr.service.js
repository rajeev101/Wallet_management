const crypto = require("node:crypto");
const jwt = require("jsonwebtoken");
const { rateLimit } = require("express-rate-limit");
const { Assignment, Settlement, Collection, Attempt, PaymentToken } = require("../models/deliveryAssignment.model");
const { Order } = require("../models/order.model");
const User = require("../models/user.model");
const { activeWallet, atomic, WalletError } = require("./walletPosting.service");
const { partnerWallet } = require("./deliveryFunding.service");
const { deliveryCommand, record, validId } = require("./deliveryAssignment.service");
const { verifyPurchase } = require("./deliveryCollection.service");
const { digest } = require("./deviceBinding.service");
const { validateStudentId, validationError } = require("../../../shared/validation.mjs");

const secret = process.env.DP_QR_SECRET;
if (["DP_ACCOUNTS", "DP_ASSIGNMENT", "DP_COLLECTION"].some(key => process.env[key] !== "true") ||
  !secret || Buffer.byteLength(secret) < 32 || [process.env.JWT_SECRET, process.env.DP_JWT_SECRET].includes(secret)) {
  throw new Error("DP_QR requires partner accounts, dispatch, collection and a distinct DP_QR_SECRET of at least 32 bytes.");
}
const prefix = "MAPA-DP:1:";
const purpose = "DELIVERY_COLLECTION";
const issuer = "mapa-delivery";
const audience = "mapa-buyer";
const keyId = "delivery-v1";
const lifetime = 120;
const unavailable = () => new WalletError(409, "Payment request unavailable. Refresh the order.");
const expired = () => new WalletError(410, "This payment code is no longer active. Ask for a new code.");
const invalid = () => new WalletError(400, "Invalid delivery payment code.");

const limit = rateLimit({
  windowMs: 60000, limit: 20, keyGenerator: req => String(req.user.userId),
  standardHeaders: "draft-7", legacyHeaders: false,
  message: { success: false, message: "Too many delivery payment requests. Please try again later." },
});

async function context(assignment, session, buyerId) {
  if (!assignment || !["COLLECTED", "AWAITING_CUSTOMER_PAYMENT"].includes(assignment.state)) throw unavailable();
  const order = await Order.findOne({
    _id: assignment.orderId, workflow: "DP_V1", status: "PROCESSING", paymentStatus: "UNPAID", paymentId: null,
    ...(buyerId ? { buyerId } : {}),
  }).session(session);
  if (!order) throw new WalletError(404, "Delivery order not found.");
  const settlement = await Settlement.findOne({
    _id: order._id, activeAssignmentId: assignment._id, purchasingAssignmentId: assignment._id,
    assignmentGeneration: assignment.generation, vendorState: "SUCCESS", stockState: "COLLECTED",
    merchantId: order.merchantId, vendorDue: order.totals.subtotal, buyerDue: order.totals.payable,
    currency: "INR", cancelledAt: null, blockedCaseId: null, buyerTxId: null,
  }).session(session);
  if (!settlement || order.totals.currency !== "INR" || order.totals.deliveryCharge !== 0 ||
    order.totals.payable !== order.totals.subtotal || !Number.isSafeInteger(order.totals.payable) ||
    order.totals.payable <= 0 || !await Collection.exists({
      orderId: order._id, assignmentId: assignment._id, dpId: assignment.dpId,
      vendorTxId: settlement.vendorTxId, collectedAt: assignment.collectedAt,
    }).session(session)) throw unavailable();
  await verifyPurchase(order, settlement, assignment, session);
  const { partner, user, wallet: recipient } = await partnerWallet(assignment.dpId, session, true);
  const buyer = await User.findOne({ _id: order.buyerId, accountType: { $in: ["student", "customer"] },
    accountVerificationStatus: "verified" }).select("accountType student_id").session(session);
  if (partner.availability !== "BUSY" || !buyer || (buyer.accountType === "student" &&
    validationError(validateStudentId, buyer.student_id))) throw unavailable();
  const payer = await activeWallet(buyer, session);
  return { order, settlement, partner, user, payer, recipient };
}

async function retire(token, session) {
  const now = new Date();
  token.state = token.expiresAt <= now ? "EXPIRED" : "REVOKED";
  token.revokedAt = now;
  const result = await Attempt.updateOne({ _id: token.attemptId, orderId: token.orderId, assignmentId: token.assignmentId,
    leg: "CUSTOMER", status: "READY" }, { $set: { status: token.state } }, { session });
  if (!result.matchedCount) throw unavailable();
  await token.save({ session });
}

async function issue(req, res) {
  const { assignmentId } = req.params;
  const { expectedVersion, idempotencyKey, replace = false } = req.body || {};
  if (!validId(assignmentId) || !Number.isSafeInteger(expectedVersion) || expectedVersion < 0 ||
    typeof replace !== "boolean" || Object.keys(req.body).some(key => !["expectedVersion", "idempotencyKey", "replace"].includes(key))) {
    throw new WalletError(400, "Provide the current assignment version and request key only, with optional replacement.");
  }
  const dpId = req.dp.user._id;
  const result = await deliveryCommand(dpId, idempotencyKey, ["payment-request", assignmentId, expectedVersion, replace],
    async (session, command) => {
      const assignment = await Assignment.findOne({ _id: assignmentId, dpId, isOpen: true }).session(session);
      if (!assignment) throw new WalletError(404, "Assignment not found.");
      const { order, settlement, partner } = await context(assignment, session);
      if (settlement.version !== expectedVersion) throw unavailable();
      if (settlement.activeTokenId) {
        if (settlement.customerState !== "TOKEN_GENERATED") throw unavailable();
        const prior = await PaymentToken.findOne({ _id: settlement.activeTokenId, orderId: order._id,
          assignmentId, state: "ACTIVE", generation: assignment.generation }).session(session);
        if (!prior) throw unavailable();
        if (!replace && prior.expiresAt > new Date()) throw new WalletError(409, "Explicitly replace the active payment code.");
        await retire(prior, session);
      } else if (!["AWAITING_PAYMENT", "EXPIRED", "FAILED"].includes(settlement.customerState)) throw unavailable();
      partner.increment();
      await partner.save({ session });
      const [attempt] = await Attempt.create([{
        orderId: order._id, assignmentId, generation: assignment.generation, dpId, payerId: order.buyerId,
        payeeId: dpId, leg: "CUSTOMER", amount: order.totals.payable, currency: "INR",
        requestKeyDigest: digest(command.commandKey), status: "READY",
      }], { session });
      const nonce = crypto.randomBytes(32).toString("hex");
      const iat = Math.floor(Date.now() / 1000);
      const expiresAt = new Date((iat + lifetime) * 1000);
      const code = prefix + jwt.sign({ purpose, nonce, iat }, secret, {
        algorithm: "HS256", keyid: keyId, issuer, audience, jwtid: crypto.randomUUID(), expiresIn: lifetime,
      });
      const [token] = await PaymentToken.create([{
        attemptId: attempt._id, orderId: order._id, assignmentId, generation: assignment.generation,
        tokenDigest: digest(code), nonceDigest: digest(nonce), keyId, purpose, issuedAt: new Date(iat * 1000),
        expiresAt, state: "ACTIVE",
      }], { session });
      settlement.activeTokenId = token._id;
      settlement.customerState = "TOKEN_GENERATED";
      assignment.state = "AWAITING_CUSTOMER_PAYMENT";
      await assignment.save({ session });
      const metadata = await record(order, settlement, assignment, null, {
        ...command, actorId: dpId, eventType: "CustomerPaymentRequested", attemptId: attempt._id,
        result: { requestId: attempt._id, expiresAt },
      }, session);
      // The display code leaves this transaction once, never through the replay record.
      return { ...metadata, code };
    });
  res.status(result.replayed ? 200 : 201).json({ success: true, ...result });
}

function verifyCode(code) {
  if (typeof code !== "string" || code.length > 1024 || !code.startsWith(prefix)) throw invalid();
  try {
    const { header, payload } = jwt.verify(code.slice(prefix.length), secret, {
      algorithms: ["HS256"], issuer, audience, complete: true, maxAge: lifetime,
    });
    if (header.kid !== keyId || payload.purpose !== purpose || typeof payload.nonce !== "string" ||
      payload.exp !== payload.iat + lifetime) throw invalid();
    return payload;
  } catch (error) {
    if (error instanceof jwt.TokenExpiredError) throw expired();
    if (error instanceof jwt.JsonWebTokenError) throw invalid();
    throw error;
  }
}

async function resolveRequest(code, buyerId, session) {
  const claims = verifyCode(code);
  const token = await PaymentToken.findOne({
    tokenDigest: digest(code), nonceDigest: digest(claims.nonce), keyId, purpose, state: "ACTIVE",
    expiresAt: new Date(claims.exp * 1000),
  }).session(session);
  if (!token) throw expired();
  const assignment = await Assignment.findOne({
    _id: token.assignmentId, generation: token.generation, orderId: token.orderId,
    state: "AWAITING_CUSTOMER_PAYMENT", isOpen: true,
  }).session(session);
  const current = await context(assignment, session, buyerId);
  const { order, settlement } = current;
  const attempt = await Attempt.findOne({
    _id: token.attemptId, orderId: order._id, assignmentId: assignment._id, generation: assignment.generation,
    leg: "CUSTOMER", status: "READY", payerId: order.buyerId, payeeId: assignment.dpId, dpId: assignment.dpId,
    currency: "INR", amount: order.totals.payable,
  }).session(session);
  if (!attempt || settlement.customerState !== "TOKEN_GENERATED" || !token._id.equals(settlement.activeTokenId)) throw unavailable();
  if (token.expiresAt <= new Date()) throw expired();
  return { ...current, assignment, attempt, token };
}

async function preview(req, res) {
  const code = req.body?.code;
  if (!code || Object.keys(req.body).length !== 1) throw invalid();
  const details = await atomic(async session => {
    const { order, user, partner, token } = await resolveRequest(code, req.user.userId, session);
    return { requestId: token.attemptId, orderNo: order.orderNo, partnerName: user.name, partnerCode: partner.partnerCode,
      amount: order.totals.payable, currency: "INR", purpose, expiresAt: token.expiresAt,
      paymentEnabled: process.env.DP_BUYER_PAY === "true" };
  });
  res.json({ success: true, ...details });
}

async function expireRequests() {
  const due = await PaymentToken.find({ state: "ACTIVE", expiresAt: { $lte: new Date() } })
    .select("_id").sort({ expiresAt: 1 }).limit(50);
  for (const row of due) {
    await atomic(async session => {
      const token = await PaymentToken.findOne({ _id: row._id, state: "ACTIVE", expiresAt: { $lte: new Date() } }).session(session);
      if (!token) return;
      const settlement = await Settlement.findOne({ _id: token.orderId, activeTokenId: token._id,
        activeAssignmentId: token.assignmentId, customerState: "TOKEN_GENERATED" }).session(session);
      if (!settlement) {
        console.error("Delivery request needs reconciliation:", String(token._id));
        return;
      }
      const assignment = await Assignment.findById(token.assignmentId).session(session);
      const order = await Order.findById(token.orderId).session(session);
      await retire(token, session);
      settlement.activeTokenId = undefined;
      settlement.customerState = "EXPIRED";
      await record(order, settlement, assignment, null, {
        eventType: "CustomerPaymentExpired", commandKey: `qr-expire:${token._id}`, attemptId: token.attemptId,
      }, session);
    });
  }
}

module.exports = { limit, issue, preview, expireRequests, resolveRequest };
