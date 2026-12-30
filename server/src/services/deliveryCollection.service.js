const { Assignment, Settlement, Attempt, Collection, DeliveryCase } = require("../models/deliveryAssignment.model");
const { Partner } = require("../models/deliveryPartner.model");
const { Order } = require("../models/order.model");
const Transaction = require("../models/transaction.model");
const Wallet = require("../models/wallet.model");
const { WalletError, verifyTransfer } = require("./walletPosting.service");
const { validId, deliveryCommand, record } = require("./deliveryAssignment.service");
const deliverReservedStock = require("./deliverReservedStock");

function counts(actual) {
  if (!Array.isArray(actual) || actual.length > 50 || actual.some(line => !line || !validId(line.variantId) ||
    !Number.isSafeInteger(line.quantity) || line.quantity < 0 || Object.keys(line).length !== 2) ||
    new Set(actual.map(line => line.variantId)).size !== actual.length) {
    throw new WalletError(400, "Submit one nonnegative whole pack count per variant.");
  }
  return actual.map(({ variantId, quantity }) => ({ variantId, quantity }))
    .sort((a, b) => a.variantId.localeCompare(b.variantId));
}

async function verifyPurchase(order, settlement, assignment, session) {
  const tx = await Transaction.findOne({
    _id: settlement.vendorTxId, orderId: order._id, assignmentId: assignment._id, dpId: assignment.dpId,
    merchantId: order.merchantId, createdBy: assignment.dpId, amount: order.totals.subtotal, currency: "INR",
    type: "payment", purpose: "DP_VENDOR", status: "completed", journaled: true,
  }).session(session);
  if (!tx || !await Attempt.exists({
    _id: tx.attemptId, transactionId: tx._id, orderId: order._id, assignmentId: assignment._id,
    generation: assignment.generation, leg: "VENDOR", status: "SUCCEEDED", amount: tx.amount,
    dpId: assignment.dpId, payerId: assignment.dpId, payeeId: order.merchantId, currency: "INR",
  }).session(session) ||
    !await Wallet.exists({ _id: tx.fromWallet, owner: assignment.dpId, ownerType: "delivery_partner" }).session(session) ||
    !await Wallet.exists({ _id: tx.toWallet, owner: order.merchantId, ownerType: "vendor" }).session(session)) {
    throw new WalletError(409, "Vendor payment could not be verified.");
  }
  await verifyTransfer(tx, session);
}

async function changeCollection(req, res) {
  const { assignmentId, caseId } = req.params;
  const { expectedVersion, idempotencyKey, reason } = req.body || {};
  const review = Boolean(caseId);
  const actorId = review ? req.admin._id : req.dp.user._id;
  const fields = ["expectedVersion", "idempotencyKey", review ? "reason" : "actual"];
  if (!validId(caseId || assignmentId) || !Number.isSafeInteger(expectedVersion) || expectedVersion < 0 ||
    Object.keys(req.body).some(key => !fields.includes(key)) ||
    (review && (typeof reason !== "string" || !reason.trim() || reason.length > 250))) {
    throw new WalletError(400, "Invalid collection request or missing review reason.");
  }
  const actual = review || req.body.actual === undefined ? undefined : counts(req.body.actual);
  const result = await deliveryCommand(actorId, idempotencyKey, ["collection", assignmentId, caseId, expectedVersion, actual, reason],
    async (session, command) => {
      let issue = review && await DeliveryCase.findOne({ _id: caseId, status: "OPEN" }).session(session);
      if (review && !issue) throw new WalletError(409, "No open collection case.");
      const assignment = await Assignment.findOne({
        _id: review ? issue.assignmentId : assignmentId, isOpen: true, ...(review ? {} : { dpId: actorId }),
      }).session(session);
      if (!assignment) throw new WalletError(404, "Assignment not found.");
      if (!review && assignment.state === "BLOCKED") {
        issue = await DeliveryCase.findOne({ assignmentId, orderId: assignment.orderId, openedBy: actorId,
          kind: "QUANTITY_MISMATCH", status: "OPEN" }).session(session);
        if (!issue) throw new WalletError(409, "Pickup hold cannot be resolved by this partner.");
      }
      const settlement = await Settlement.findOne({
        _id: assignment.orderId, version: expectedVersion, activeAssignmentId: assignment._id,
        purchasingAssignmentId: assignment._id, assignmentGeneration: assignment.generation,
        vendorState: "SUCCESS", vendorTxId: { $ne: null }, stockState: "RESERVED",
        customerState: "AWAITING_PAYMENT", cancelledAt: null, blockedCaseId: issue?._id || null,
      }).session(session);
      if (!settlement || assignment.state !== (issue ? "BLOCKED" : "COLLECTING") ||
        (review && (!issue.orderId.equals(assignment.orderId) || !issue.openedBy.equals(assignment.dpId)))) {
        throw new WalletError(409, "Collection unavailable. Refresh the assignment.");
      }
      const order = await Order.findOne({
        _id: assignment.orderId, workflow: "DP_V1", status: "PROCESSING", merchantId: settlement.merchantId,
        paymentStatus: "UNPAID", paymentId: null, "totals.subtotal": settlement.vendorDue,
      }).session(session);
      if (!order) throw new WalletError(409, "Order is not eligible for collection.");
      await verifyPurchase(order, settlement, assignment, session);
      const partner = await Partner.findOne({ _id: assignment.dpId, status: "ACTIVE", availability: "BUSY" }).session(session);
      if (!partner) throw new WalletError(409, "Purchasing partner is not active.");
      partner.increment();
      await partner.save({ session });
      const details = { ...command, actorId, transactionId: settlement.vendorTxId };
      if (review) {
        issue.status = "RETRY_APPROVED";
        issue.approvedAt = new Date();
        issue.approvedBy = actorId;
        issue.reason = reason.trim();
        await issue.save({ session });
        settlement.blockedCaseId = undefined;
        assignment.state = "COLLECTING";
        details.eventType = "CollectionRetryApproved";
        details.result = { caseId: issue._id };
        details.reason = issue.reason;
      } else {
        const lines = order.items.map(({ variantId, quantity }) => ({ variantId, quantity }));
        // Older clients still send counts. Never treat a reported shortage as a complete pickup.
        if (actual && (actual.length !== lines.length || actual.some(item =>
          !lines.some(line => line.variantId.equals(item.variantId) && line.quantity === item.quantity)))) {
          throw new WalletError(409, "Confirm pickup only after receiving the complete order.");
        }
        await deliverReservedStock(order, actorId, session, assignment._id);
        assignment.collectedAt = new Date();
        if (issue) {
          issue.status = "PICKUP_CONFIRMED";
          issue.resolvedAt = assignment.collectedAt;
          issue.resolvedBy = actorId;
          await issue.save({ session });
          settlement.blockedCaseId = undefined;
        }
        await Collection.create([{
          orderId: order._id, assignmentId, dpId: actorId, vendorTxId: settlement.vendorTxId,
          actual: lines, collectedAt: assignment.collectedAt,
        }], { session });
        settlement.stockState = "COLLECTED";
        assignment.state = "COLLECTED";
        details.eventType = "ProductCollected";
        details.result = { collectedAt: assignment.collectedAt, ...(issue && { caseId: issue._id }) };
      }
      await assignment.save({ session });
      return record(order, settlement, assignment, null, details, session);
    });
  const blocked = result.state === "BLOCKED";
  res.status(blocked ? 409 : 200).json({ success: !blocked, ...result,
    ...(blocked ? { code: "QUANTITY_MISMATCH", message: "Refresh and confirm the complete pickup." } : {}) });
}

module.exports = { changeCollection, verifyPurchase };
