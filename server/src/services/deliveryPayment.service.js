const { Assignment, Settlement, Attempt, PaymentToken, Confirmation } = require("../models/deliveryAssignment.model");
const { Order } = require("../models/order.model");
const User = require("../models/user.model");
const Wallet = require("../models/wallet.model");
const Transaction = require("../models/transaction.model");
const { atomic, execute, post, verifyTransfer, WalletError } = require("./walletPosting.service");
const { record, validId } = require("./deliveryAssignment.service");
const { digest } = require("./deviceBinding.service");

function receipt(tx) {
  return { _id: tx._id, status: tx.status, purpose: tx.purpose, amount: tx.amount, currency: tx.currency, createdAt: tx.createdAt };
}

async function confirm(req, res) {
  const { code, requestId, confirmed, idempotencyKey } = req.body || {};
  if (typeof code !== "string" || code.length > 1024 || !validId(requestId) || confirmed !== true ||
    Object.keys(req.body).length !== 4) {
    throw new WalletError(400, "Confirm the scanned request without changing its payment terms.");
  }
  const buyerId = req.user.userId;
  const fingerprint = JSON.stringify(["DP_COLLECTION", requestId, digest(code)]);
  // Resolve a committed retry before checking expiry or consumption of the original code.
  const { response } = await execute(buyerId, idempotencyKey, fingerprint, async session => {
    const { resolveRequest } = require("./deliveryQr.service");
    const { order, settlement, partner, payer, recipient, assignment, attempt, token } =
      await resolveRequest(code, buyerId, session);
    if (!attempt._id.equals(requestId) || payer._id.equals(recipient._id)) {
      throw new WalletError(409, "Payment request changed. Scan the current code.");
    }
    const eligible = await User.updateOne({
      _id: buyerId, accountType: req.user.accountType, accountVerificationStatus: "verified",
      ...((req.authSession.authVersion === 0) ? { $or: [{ authVersion: 0 }, { authVersion: { $exists: false } }] }
        : { authVersion: req.authSession.authVersion }),
    }, { $inc: { deliveryEligibilityVersion: 1 } }, { session, timestamps: false });
    if (!eligible.matchedCount) throw new WalletError(403, "Account changed. Sign in again.");
    partner.increment();
    await partner.save({ session });
    const now = new Date();
    if (token.expiresAt <= now) throw new WalletError(410, "This payment code expired.");
    settlement.activeTokenId = undefined;
    const event = { actorId: buyerId, attemptId: attempt._id, commandKey: `buyer-payment:${attempt._id}` };
    if (payer.balance < order.totals.payable) {
      token.state = "REVOKED";
      token.revokedAt = now;
      attempt.status = "FAILED";
      attempt.reasonCode = "INSUFFICIENT_BALANCE";
      settlement.customerState = "FAILED";
      await token.save({ session });
      await attempt.save({ session });
      await record(order, settlement, assignment, null, { ...event, eventType: "CustomerPaymentFailed" }, session);
      return { response: { success: false, code: attempt.reasonCode, message: "Insufficient wallet balance. Request a fresh code after funding." } };
    }
    const tx = new Transaction({
      type: "payment", status: "completed", purpose: "DP_COLLECTION", currency: "INR",
      orderId: order._id, assignmentId: assignment._id, dpId: assignment.dpId, attemptId: attempt._id,
      amount: order.totals.payable, fromWallet: payer._id, toWallet: recipient._id, createdBy: buyerId,
      description: `Delivery payment ${order.orderNo}`,
    });
    await post(tx, session);
    token.state = "CONSUMED";
    token.consumedAt = now;
    attempt.status = "SUCCEEDED";
    attempt.transactionId = tx._id;
    settlement.customerState = "SUCCESS";
    settlement.buyerTxId = tx._id;
    settlement.buyerPaidAt = tx.createdAt;
    settlement.exposureSince = undefined;
    assignment.state = "PAYMENT_CONFIRMED";
    order.paymentStatus = "PAID";
    await token.save({ session });
    await attempt.save({ session });
    await assignment.save({ session });
    await order.save({ session });
    await record(order, settlement, assignment, null, {
      ...event, eventType: "CustomerPaymentCompleted", transactionId: tx._id,
    }, session);
    return { response: { success: true, orderNo: order.orderNo, paymentStatus: "PAID", transaction: receipt(tx) } };
  });
  res.status(response.success ? 200 : 409).json(response);
}

async function verifiedReceipt(order, session) {
  const settlement = await Settlement.findOne({ _id: order._id, customerState: "SUCCESS", vendorState: "SUCCESS",
    buyerDue: order.totals.payable, currency: "INR", activeTokenId: null, exposureSince: null, stockState: "COLLECTED" }).session(session);
  const tx = settlement && await Transaction.findOne({
    _id: settlement.buyerTxId, assignmentId: settlement.purchasingAssignmentId, orderId: order._id,
    status: "completed", type: "payment", purpose: "DP_COLLECTION", createdBy: order.buyerId,
    amount: order.totals.payable, currency: "INR", journaled: true,
  }).session(session);
  const delivered = order.status === "DELIVERED";
  const invalid = () => new WalletError(409, "Delivery payment could not be verified. Contact support.");
  if (!tx?.assignmentId || !tx.createdAt || order.paymentStatus !== "PAID" ||
    settlement.buyerPaidAt?.getTime() !== tx.createdAt.getTime()) throw invalid();
  if (delivered) {
    if (!settlement.deliveredAt || settlement.activeAssignmentId ||
      !await Confirmation.exists({ _id: order._id, assignmentId: tx.assignmentId, dpId: tx.dpId, confirmedBy: tx.dpId,
        method: "DP_ATTESTATION", buyerTxId: tx._id, handedOverAt: settlement.deliveredAt }).session(session)) throw invalid();
  } else if (order.status !== "PROCESSING" || settlement.deliveredAt || !tx.assignmentId.equals(settlement.activeAssignmentId)) {
    throw invalid();
  }
  if (!await Assignment.exists({ _id: tx.assignmentId, orderId: order._id, dpId: tx.dpId,
      state: delivered ? "COMPLETED" : "PAYMENT_CONFIRMED", closedAt: settlement.deliveredAt || null,
      isOpen: !delivered, generation: settlement.assignmentGeneration }).session(session) ||
    !await Wallet.exists({ _id: tx.fromWallet, owner: order.buyerId }).session(session) ||
    !await Wallet.exists({ _id: tx.toWallet, owner: tx.dpId, ownerType: "delivery_partner" }).session(session) ||
    !await Attempt.exists({ _id: tx.attemptId, status: "SUCCEEDED", leg: "CUSTOMER", transactionId: tx._id,
      dpId: tx.dpId, generation: settlement.assignmentGeneration, currency: tx.currency,
      assignmentId: tx.assignmentId, orderId: order._id, payerId: order.buyerId, payeeId: tx.dpId, amount: tx.amount }).session(session) ||
    !await PaymentToken.exists({ attemptId: tx.attemptId, assignmentId: tx.assignmentId, orderId: order._id,
      generation: settlement.assignmentGeneration, state: "CONSUMED", consumedAt: { $type: "date" } }).session(session)) {
    throw invalid();
  }
  await verifyTransfer(tx, session);
  return receipt(tx);
}

async function paymentStatus(req, res) {
  const result = await atomic(async session => {
    const filter = { workflow: "DP_V1" };
    if (req.dp) {
      if (!validId(req.params.assignmentId)) throw new WalletError(400, "Invalid assignment.");
      const assignment = await Assignment.findOne({ _id: req.params.assignmentId, dpId: req.dp.user._id,
        $or: [{ isOpen: true }, { state: "COMPLETED" }] }).session(session);
      if (!assignment) throw new WalletError(404, "Assignment not found.");
      filter._id = assignment.orderId;
    } else {
      filter.orderNo = req.params.orderNo;
      filter.buyerId = req.user.userId;
    }
    const order = await Order.findOne(filter).session(session);
    if (!order) throw new WalletError(404, "Delivery order not found.");
    const transaction = order.paymentStatus === "PAID" ? await verifiedReceipt(order, session) : undefined;
    if (req.dp && order.paymentStatus === "UNPAID") {
      const settlement = await Settlement.findById(order._id).select("version").session(session);
      if (!settlement) throw new WalletError(409, "Delivery settlement unavailable.");
      return { success: true, orderNo: order.orderNo, paymentStatus: order.paymentStatus, version: settlement.version };
    }
    return { success: true, orderNo: order.orderNo, paymentStatus: order.paymentStatus, transaction };
  });
  res.json(result);
}

module.exports = { confirm, paymentStatus, verifiedReceipt };
