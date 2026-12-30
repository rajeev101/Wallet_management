const { Settlement, Assignment, Event, Collection, DeliveryCase, Confirmation } = require("../models/deliveryAssignment.model");
const { Order } = require("../models/order.model");
const { Partner } = require("../models/deliveryPartner.model");
const { AuditEvent } = require("../models/catalogSupport.model");
const Notification = require("../models/notification.model");
const PushDelivery = require("../models/pushDelivery.model");
const User = require("../models/user.model");
const { atomic, WalletError } = require("./walletPosting.service");
const { partnerWallet } = require("./deliveryFunding.service");
const { digest } = require("./deviceBinding.service");
const deliverySlots = require("../../../shared/deliverySlots.json");

const labels = {
  OrderCreated: "Order placed. Awaiting assignment.",
  DeliveryPartnerAssigned: "Delivery partner assigned.",
  AssignmentReassigned: "Delivery partner reassigned.",
  AssignmentAccepted: "Delivery partner accepted the order.",
  AssignmentDeclined: "Awaiting a new delivery partner.",
  AssignmentExpired: "Delivery offer expired. Awaiting reassignment.",
  CollectionStarted: "Delivery partner is preparing for vendor collection.",
  VendorPaymentCompleted: "Vendor payment completed.",
  VendorPaymentFailed: "Vendor payment declined. Review the assignment.",
  CollectionBlocked: "Collection quantities differ. Dispatch review required.",
  CollectionRetryApproved: "Dispatch approved a new collection count.",
  ProductCollected: "Products collected from the vendor.",
  CustomerPaymentRequested: "Delivery payment requested. Scan the code in your wallet to review.",
  CustomerPaymentExpired: "Delivery payment request expired.",
  CustomerPaymentCompleted: "Delivery payment confirmed. Handover is pending.",
  CustomerPaymentFailed: "Delivery payment declined. A fresh code is required.",
  DeliveryCompleted: "Order delivered. Handover confirmed by the delivery partner.",
  OrderCancelled: "Order cancelled.",
};
const conflict = message => { throw new WalletError(409, message); };
const validId = value => typeof value === "string" && /^[a-f0-9]{24}$/.test(value);
function deliveryWorkflowEnabled() {
  return ["DP_ACCOUNTS", "DP_ASSIGNMENT", "DP_VENDOR_PAY", "DP_COLLECTION", "DP_QR", "DP_BUYER_PAY", "DP_HANDOVER"]
    .every(flag => process.env[flag] === "true");
}

async function notify(order, event, previous, session) {
  const vendorPayment = event.eventType === "VendorPaymentCompleted" || event.eventType === "VendorPaymentFailed";
  const admins = await User.find({ accountType: "admin",
    dpAdminScopes: vendorPayment || event.eventType.startsWith("CustomerPayment") ? { $in: ["dispatch", "read"] } : "dispatch" }).select("_id").session(session);
  const recipients = admins.map(admin => ({ id: admin._id, admin: true }));
  if (!vendorPayment && !["CollectionBlocked", "CollectionRetryApproved"].includes(event.eventType)) {
    recipients.push({ id: order.buyerId, customer: true });
  }
  if (event.eventType === "VendorPaymentCompleted") recipients.push({ id: order.merchantId, vendor: true });
  if (event.dpId) recipients.push({ id: event.dpId, partner: true });
  if (previous) recipients.push({ id: previous.dpId, partner: true, removed: true });
  for (const { id, admin, partner, removed, vendor, customer } of recipients) {
    const eventKey = `delivery:${event._id}:${id}`;
    let message = removed ? "You are no longer assigned to this order."
      : event.reasonCode === "LOW_FLOAT" ? "Vendor payment blocked: insufficient partner wallet funds."
        : labels[event.eventType];
    let pushBody = "Open the app for a delivery update.";
    if (customer && event.eventType === "AssignmentAccepted") {
      pushBody = "Your delivery partner has accepted your order.";
      message = pushBody;
      if (order.deliveryFrom) {
        const date = order.deliveryFrom.toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium" });
        message += ` Estimated delivery: ${date} (IST) or earlier.`;
      }
      if (order.preferredSlot) message += ` Preferred time: ${deliverySlots[order.preferredSlot]} IST.`;
    } else if (customer && event.eventType === "DeliveryCompleted") {
      pushBody = "Your order has been delivered.";
    }
    await new Notification({ recipient: id, eventKey, type: "delivery", text: `${order.orderNo}: ${message}` }).save({ session });
    // PushDelivery is the transactional outbox; no provider calls before commit.
    if (!admin && !vendor && process.env.DP_NOTIFY === "true") {
      const liveOffer = partner && !removed && ["ASSIGNED", "ACCEPTED", "COLLECTING", "BLOCKED", "COLLECTED", "AWAITING_CUSTOMER_PAYMENT", "PAYMENT_CONFIRMED"].includes(event.result.state);
      await PushDelivery.create([{
        eventKey, recipient: id, deliveryEventId: event._id, partnerApp: Boolean(partner),
        paymentRequestId: event.eventType === "CustomerPaymentRequested" ? event.attemptId : undefined,
        assignmentId: liveOffer ? event.assignmentId : undefined,
        title: "MA-PA delivery", body: pushBody,
      }], { session });
    }
  }
}

async function record(order, settlement, assignment, previous, details, session) {
  settlement.sequence += 1;
  await settlement.save({ session });
  const result = {
    state: settlement.cancelledAt ? "CANCELLED" : settlement.activeAssignmentId ? assignment.state : "UNASSIGNED",
    assignmentId: settlement.activeAssignmentId, version: settlement.version,
    ...details.result,
  };
  const [event] = await Event.create([{
    ...details, orderId: order._id, assignmentId: assignment?._id, dpId: assignment?.dpId,
    sequence: settlement.sequence, result,
  }], { session });
  if (details.reason && details.actorId) {
    await AuditEvent.create([{ actor: details.actorId, targetType: "Order", targetId: order._id,
      action: details.eventType, revision: settlement.sequence, reason: details.reason, changes: result }], { session });
  }
  await notify(order, event, previous, session);
  return result;
}

async function createDelivery(order, session) {
  const settlement = new Settlement({
    _id: order._id, orderNo: order.orderNo, merchantId: order.merchantId, deliveryFrom: order.deliveryFrom,
    preferredSlot: order.preferredSlot,
    currency: order.totals.currency, vendorDue: order.totals.subtotal, buyerDue: order.totals.payable,
  });
  await record(order, settlement, null, null, {
    eventType: "OrderCreated", actorId: order.buyerId, commandKey: `placed:${order._id}`,
  }, session);
}

async function eligible(id, availability, due, session) {
  const { partner, wallet } = await partnerWallet(id, session, true);
  if (partner.availability !== availability) conflict("Partner is not available for this action.");
  if (wallet.balance < due) conflict("Insufficient partner wallet balance.");
  return partner;
}

async function close(assignment, settlement, state, session) {
  assignment.state = state;
  assignment.isOpen = false;
  assignment.closedAt = new Date();
  await assignment.save({ session });
  settlement.activeAssignmentId = undefined;
  const partner = await Partner.findOne({ _id: assignment.dpId,
    ...(state === "COMPLETED" ? { status: "ACTIVE", availability: "BUSY" } : {}) }).session(session);
  if (!partner) conflict("Assigned partner missing.");
  partner.availability = partner.status === "ACTIVE" ? "AVAILABLE" : "OFF_DUTY";
  await partner.save({ session });
}

async function handover(req, res) {
  const { assignmentId } = req.params;
  const { expectedVersion, idempotencyKey, confirmed } = req.body || {};
  const actorId = req.dp.user._id;
  if (!validId(assignmentId) || confirmed !== true || !Number.isSafeInteger(expectedVersion) || expectedVersion < 0 ||
    Object.keys(req.body).length !== 3) throw new WalletError(400, "Confirm handover with the current assignment version and request key.");
  const result = await deliveryCommand(actorId, idempotencyKey, ["handover", assignmentId, expectedVersion],
    async (session, command) => {
      const assignment = await Assignment.findOne({ _id: assignmentId, dpId: actorId }).session(session);
      if (!assignment) throw new WalletError(404, "Assignment not found.");
      if (!assignment.isOpen || assignment.state !== "PAYMENT_CONFIRMED" || !assignment.collectedAt) {
        conflict("Handover requires an open assignment with confirmed payment.");
      }
      const order = await Order.findOne({ _id: assignment.orderId, workflow: "DP_V1", status: "PROCESSING",
        paymentStatus: "PAID", paymentId: null }).session(session);
      if (!order || order.totals.currency !== "INR" || order.totals.deliveryCharge !== 0 ||
        order.totals.payable !== order.totals.subtotal) conflict("Order not ready for handover.");
      const settlement = await Settlement.findOne({ _id: order._id, version: expectedVersion,
        activeAssignmentId: assignmentId, purchasingAssignmentId: assignmentId, assignmentGeneration: assignment.generation,
        merchantId: order.merchantId, vendorDue: order.totals.subtotal, cancelledAt: null, deliveredAt: null,
        blockedCaseId: null }).session(session);
      if (!settlement || !settlement.vendorPaidAt || await DeliveryCase.exists({ orderId: order._id, status: "OPEN" }).session(session)) {
        conflict("Delivery changed or blocked. Refresh the assignment.");
      }
      const pickup = await Collection.findOne({ orderId: order._id, assignmentId, dpId: actorId,
        vendorTxId: settlement.vendorTxId, collectedAt: assignment.collectedAt }).session(session);
      if (!pickup || pickup.actual.length !== order.items.length || order.items.some(line =>
        !pickup.actual.some(item => item.variantId.equals(line.variantId) && item.quantity === line.quantity))) {
        conflict("Product collection could not be verified.");
      }
      await require("./deliveryCollection.service").verifyPurchase(order, settlement, assignment, session);
      const payment = await require("./deliveryPayment.service").verifiedReceipt(order, session);
      await close(assignment, settlement, "COMPLETED", session);
      const handedOverAt = assignment.closedAt;
      await Confirmation.create([{ _id: order._id, assignmentId, dpId: actorId, confirmedBy: actorId,
        method: "DP_ATTESTATION", buyerTxId: payment._id, handedOverAt }], { session });
      settlement.deliveredAt = handedOverAt;
      order.status = "DELIVERED";
      order.history.push({ status: order.status, actorId, at: handedOverAt });
      await order.save({ session });
      return record(order, settlement, assignment, null, {
        ...command, actorId, eventType: "DeliveryCompleted", transactionId: payment._id,
        result: { state: assignment.state, assignmentId: assignment._id, handedOverAt },
      }, session);
    });
  res.json({ success: true, ...result });
}

function advance(order, status, actorId) {
  if (order.status === status) return;
  order.status = status;
  order.history.push({ status, actorId });
}

async function transition(input, session) {
  const { action, actorId, orderNo, assignmentId, dpId, expectedVersion, commandKey, fingerprint, reason } = input;
  const partnerAction = Boolean(assignmentId);
  const current = partnerAction && await Assignment.findOne({
    _id: assignmentId, isOpen: true, ...(actorId ? { dpId: actorId } : {}),
  }).session(session);
  if (partnerAction && !current) throw new WalletError(404, "Assignment not found.");
  const settlement = await Settlement.findOne(current ? { _id: current.orderId } : { orderNo }).session(session);
  if (!settlement) throw new WalletError(404, "Delivery order not found.");
  const order = await Order.findOne({ _id: settlement._id, workflow: "DP_V1" }).session(session);
  if (!order || order.paymentStatus !== "UNPAID" || order.paymentId || !["PLACED", "CONFIRMED", "PROCESSING"].includes(order.status) ||
    settlement.cancelledAt || settlement.blockedCaseId || settlement.purchasingAssignmentId ||
    settlement.vendorTxId || !["PENDING", "FAILED"].includes(settlement.vendorState) ||
    settlement.customerState !== "AWAITING_PAYMENT" || settlement.stockState !== "NONE") {
    conflict("Order is not open for dispatch.");
  }
  if (action !== "expire" && settlement.version !== expectedVersion) conflict("Stale delivery version. Reload first.");
  let assignment = current || (settlement.activeAssignmentId &&
    await Assignment.findById(settlement.activeAssignmentId).session(session));
  if ((assignment || settlement.activeAssignmentId) && (!assignment?.isOpen || !assignment._id.equals(settlement.activeAssignmentId) ||
    !assignment.orderId.equals(order._id) || assignment.generation !== settlement.assignmentGeneration)) {
    conflict("Assignment changed. Reload first.");
  }
  let previous, eventType;
  if (action === "assign" || action === "reassign") {
    if ((action === "assign") === Boolean(assignment) || assignment?.dpId.equals(dpId)) conflict("Invalid assignment change.");
    const partner = await eligible(dpId, "AVAILABLE", settlement.vendorDue, session);
    if (assignment) {
      previous = assignment;
      await close(previous, settlement, "REASSIGNED", session);
    }
    partner.availability = "BUSY";
    await partner.save({ session });
    settlement.assignmentGeneration += 1;
    [assignment] = await Assignment.create([{
      orderId: order._id, dpId, assignedBy: actorId, previousId: previous?._id,
      generation: settlement.assignmentGeneration, state: "ASSIGNED", isOpen: true,
      offerExpiresAt: new Date(Date.now() + 15 * 60000),
    }], { session });
    settlement.activeAssignmentId = assignment._id;
    if (order.status === "PLACED") advance(order, "CONFIRMED", actorId);
    eventType = previous ? "AssignmentReassigned" : "DeliveryPartnerAssigned";
  } else if (action === "cancel") {
    if (assignment) await close(assignment, settlement, "CANCELLED", session);
    settlement.cancelledAt = new Date();
    advance(order, "CANCELLED", actorId);
    eventType = "OrderCancelled";
  } else {
    if (action === "start-collection" ? assignment.state !== "ACCEPTED" : assignment.state !== "ASSIGNED") {
      conflict("Invalid assignment transition.");
    }
    if (assignment.state === "ASSIGNED" && (assignment.offerExpiresAt <= new Date()) !== (action === "expire")) {
      conflict("Offer expiry does not permit this action.");
    }
    if (action === "decline" || action === "expire") {
      await close(assignment, settlement, action === "expire" ? "EXPIRED" : "DECLINED", session);
      eventType = action === "expire" ? "AssignmentExpired" : "AssignmentDeclined";
    } else {
      const partner = await eligible(actorId, "BUSY", settlement.vendorDue, session);
      partner.increment();
      await partner.save({ session });
      if (action === "accept") {
        assignment.state = "ACCEPTED";
        assignment.acceptedAt = new Date();
        advance(order, "PROCESSING", actorId);
        eventType = "AssignmentAccepted";
      } else {
        assignment.state = "COLLECTING";
        assignment.collectingAt = new Date();
        eventType = "CollectionStarted";
      }
      await assignment.save({ session });
    }
  }
  if (order.isModified()) await order.save({ session });
  return record(order, settlement, assignment, previous, { actorId, eventType, commandKey, fingerprint, reason }, session);
}

async function dispatch(req, res, action) {
  const { expectedVersion, idempotencyKey, dpId, reason } = req.body || {};
  const { orderNo, assignmentId } = req.params;
  const actorId = req.dp?.user._id || req.admin._id;
  if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 0 || (assignmentId && !validId(assignmentId)) ||
    (["assign", "reassign"].includes(action) && !validId(dpId)) ||
    ((!req.dp || action === "decline" || reason !== undefined) && (typeof reason !== "string" || !reason.trim() || reason.length > 250))) {
    throw new WalletError(400, "Supply a valid action, version, request key and required reason.");
  }
  const result = await deliveryCommand(actorId, idempotencyKey, [action, orderNo, assignmentId, dpId, expectedVersion, reason],
    (session, command) => transition({ actorId, action, orderNo, assignmentId, dpId, expectedVersion, reason, ...command }, session));
  res.json({ success: true, ...result });
}

async function deliveryCommand(actorId, idempotencyKey, fields, work) {
  if (typeof idempotencyKey !== "string" || !/^[a-zA-Z0-9_-]{16,100}$/.test(idempotencyKey)) {
    throw new WalletError(400, "A valid request key is required.");
  }
  const commandKey = `${actorId}:${idempotencyKey}`;
  const fingerprint = digest(JSON.stringify(fields));
  const replay = event => {
    if (event.fingerprint !== fingerprint) conflict("Request key already used for a different action.");
    return { ...event.result, replayed: true };
  };
  let result;
  try {
    result = await atomic(async session => {
      const prior = await Event.findOne({ commandKey }).session(session).lean();
      if (prior) return replay(prior);
      return work(session, { commandKey, fingerprint });
    });
  } catch (error) {
    if (error.code !== 11000) throw error;
    const prior = await Event.findOne({ commandKey }).readConcern("majority").lean();
    if (!prior) conflict("Delivery state conflict. Reload before continuing.");
    result = replay(prior);
  }
  return result;
}

async function expireOffers() {
  const offers = await Assignment.find({ state: "ASSIGNED", offerExpiresAt: { $lte: new Date() } })
    .sort({ offerExpiresAt: 1 }).limit(50).select("_id");
  for (const offer of offers) {
    try {
      await atomic(async session => {
        if (!await Assignment.exists({ _id: offer._id, state: "ASSIGNED" }).session(session)) return;
        await transition({ action: "expire", assignmentId: offer._id, commandKey: `expire:${offer._id}` }, session);
      });
    } catch (error) {
      if (!(error instanceof WalletError)) throw error;
      console.error("Delivery offer requires review:", String(offer._id), error.message);
    }
  }
}

module.exports = { createDelivery, dispatch, handover, expireOffers, validId, record, deliveryCommand, deliveryWorkflowEnabled };
