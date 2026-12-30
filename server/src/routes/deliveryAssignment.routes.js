const { Router } = require("express");
const { Settlement, Assignment, Event, Attempt, DeliveryCase, Collection, Confirmation } = require("../models/deliveryAssignment.model");
const { Order } = require("../models/order.model");
const { Partner } = require("../models/deliveryPartner.model");
const { dispatch, validId, handover } = require("../services/deliveryAssignment.service");
const { WalletError } = require("../services/walletPosting.service");
const User = require("../models/user.model");
const admin = Router();
const partner = Router();

function page(req) {
  if (req.query.before === undefined) return {};
  if (!validId(req.query.before)) throw new WalletError(400, "Invalid cursor.");
  return { _id: { $lt: req.query.before } };
}

admin.get(["/vendor-payments", "/customer-payments"], async (req, res) => {
  res.set("Cache-Control", "private, no-store");
  if (!await User.exists({ _id: req.admin._id, accountType: "admin", dpAdminScopes: "read" })) {
    throw new WalletError(403, "Delivery finance permission required.");
  }
  const leg = req.path.startsWith("/customer-") ? "CUSTOMER" : "VENDOR";
  const payments = await Attempt.find({ leg, ...page(req) }).select("-requestKeyDigest")
    .populate("orderId", "orderNo").sort({ _id: -1 }).limit(30).lean();
  if (leg === "CUSTOMER" && payments.length) {
    const buyers = await User.find({ _id: { $in: payments.map(row => row.payerId) } })
      .select("accountType").lean();
    const roles = new Map(buyers.map(user => [String(user._id), user.accountType]));
    for (const row of payments) row.payerRole = roles.get(String(row.payerId)) ?? null;
  }
  res.json({ payments });
});
admin.use(async (req, res, next) => {
  if (!/^\/(orders|available-partners|cases|collections|deliveries|overview)(\/|$)/.test(req.path)) return next("router");
  res.set("Cache-Control", "private, no-store");
  if (!await User.exists({ _id: req.admin._id, accountType: "admin", dpAdminScopes: "dispatch" })) {
    throw new WalletError(403, "Dispatch permission required.");
  }
  next();
});
admin.get("/overview", async (req, res) => {
  const [available, pending, delivered, cancelled, cases, activity] = await Promise.all([
    Partner.countDocuments({ status: "ACTIVE", availability: "AVAILABLE" }),
    Settlement.countDocuments({ cancelledAt: null, deliveredAt: null, activeAssignmentId: null }),
    Confirmation.countDocuments(), Settlement.countDocuments({ cancelledAt: { $ne: null } }),
    DeliveryCase.countDocuments({ status: "OPEN" }),
    Assignment.aggregate([
      { $group: { _id: "$dpId", completed: { $sum: { $cond: [{ $eq: ["$state", "COMPLETED"] }, 1, 0] } },
        active: { $sum: { $cond: ["$isOpen", 1, 0] } },
        cancelled: { $sum: { $cond: [{ $eq: ["$state", "CANCELLED"] }, 1, 0] } },
        lastActivity: { $max: "$updatedAt" } } },
      { $sort: { lastActivity: -1, _id: -1 } }, { $limit: 30 },
      { $lookup: { from: Partner.collection.name, localField: "_id", foreignField: "_id", as: "partner" } },
      { $project: { completed: 1, active: 1, cancelled: 1, lastActivity: 1, partnerCode: { $first: "$partner.partnerCode" } } },
    ]),
  ]);
  res.json({ available, pending, delivered, cancelled, openCases: cases, activity });
});
admin.get("/available-partners", async (req, res) => {
  const partners = await Partner.find({ status: "ACTIVE", availability: "AVAILABLE", ...page(req) })
    .select("partnerCode").sort({ _id: -1 }).limit(30).lean();
  res.json({ partners });
});
admin.get("/orders", async (req, res) => {
  const { queue = "unassigned" } = req.query;
  if (!["assigned", "unassigned"].includes(queue)) throw new WalletError(400, "Invalid delivery queue.");
  const orders = await Settlement.find({ ...page(req), cancelledAt: null, deliveredAt: null,
    activeAssignmentId: queue === "assigned" ? { $ne: null } : null })
    .select("orderNo deliveryFrom preferredSlot version vendorDue vendorState stockState blockedCaseId activeAssignmentId").populate("activeAssignmentId", "state dpId generation offerExpiresAt")
    .sort({ _id: -1 }).limit(30).lean();
  res.json({ orders });
});
admin.get("/orders/:orderNo/events", async (req, res) => {
  const settlement = await Settlement.findOne({ orderNo: req.params.orderNo });
  if (!settlement) throw new WalletError(404, "Delivery order not found.");
  const events = await Event.find({ orderId: settlement._id, ...page(req) }).select("-commandKey -fingerprint")
    .sort({ _id: -1 }).limit(30).lean();
  res.json({ events });
});
for (const action of ["assign", "reassign", "cancel"]) {
  admin.post(`/orders/:orderNo/${action}`, (req, res) => dispatch(req, res, action));
}

async function history(req, res) {
  const filter = req.dp ? { dpId: req.dp.user._id } : {};
  if (req.query.before !== undefined) {
    if (!validId(req.query.before)) throw new WalletError(400, "Invalid delivery cursor.");
    const cursor = await Confirmation.findOne({ ...filter, _id: req.query.before }).select("handedOverAt");
    if (!cursor) throw new WalletError(400, "Invalid delivery cursor.");
    filter.$or = [{ handedOverAt: { $lt: cursor.handedOverAt } },
      { handedOverAt: cursor.handedOverAt, _id: { $lt: cursor._id } }];
  }
  const deliveries = await Confirmation.find(filter).sort({ handedOverAt: -1, _id: -1 }).limit(31)
    .select("assignmentId dpId handedOverAt buyerTxId").populate("_id", "orderNo status totals").lean();
  res.json({ deliveries: deliveries.slice(0, 30).map(({ _id, ...row }) => ({ ...row, order: _id })), more: deliveries.length > 30 });
}
admin.get("/deliveries", history);
partner.get("/history", history);
partner.get("/", async (req, res) => {
  const assignments = await Assignment.find({ dpId: req.dp.user._id, isOpen: true })
    .select("state orderId generation offerExpiresAt").populate("orderId", "orderNo totals deliveryFrom preferredSlot").lean();
  res.json({ assignments });
});
partner.get("/:assignmentId/payment-status", require("../services/deliveryPayment.service").paymentStatus);
partner.get("/:assignmentId", async (req, res) => {
  const { assignmentId } = req.params;
  if (!validId(assignmentId)) throw new WalletError(400, "Invalid assignment.");
  const assignment = await Assignment.findOne({ _id: assignmentId, dpId: req.dp.user._id, isOpen: true })
    .select("state orderId generation offerExpiresAt collectedAt")
    .populate({ path: "orderId", select: "orderNo totals items merchantId deliveryFrom preferredSlot", populate: { path: "merchantId", select: "name" } }).lean();
  const settlement = assignment?.orderId && await Settlement.findOne({ _id: assignment.orderId._id,
    activeAssignmentId: assignmentId, assignmentGeneration: assignment.generation, cancelledAt: null })
    .select("version vendorState vendorDue vendorTxId vendorPaidAt currency stockState blockedCaseId customerState");
  if (!settlement) throw new WalletError(404, "Assignment not found.");
  // Older partner apps hide collection controls when this flag is true.
  assignment.scheduled = false;
  if (process.env.DP_COLLECTION === "true" && ["COLLECTED", "AWAITING_CUSTOMER_PAYMENT", "PAYMENT_CONFIRMED"].includes(assignment.state) &&
    settlement.stockState === "COLLECTED" && settlement.vendorState === "SUCCESS" && !settlement.blockedCaseId &&
    await Collection.exists({ orderId: settlement._id, assignmentId, dpId: req.dp.user._id, vendorTxId: settlement.vendorTxId })) {
    const order = await Order.findOne({ _id: settlement._id, workflow: "DP_V1", status: "PROCESSING" })
      .select("delivery.recipientName delivery.mobile delivery.house delivery.streetArea delivery.landmark delivery.city delivery.state delivery.pincode").lean();
    if (order) assignment.orderId.delivery = order.delivery;
  }
  res.json({ assignment, version: settlement.version, settlement });
});
if (process.env.DP_VENDOR_PAY === "true") {
  const { preview, purchase } = require("../services/vendorPurchase.service");
  const { rateLimit } = require("express-rate-limit");
  const limit = rateLimit({ windowMs: 60000, limit: 30, keyGenerator: req => String(req.dp.user._id),
    standardHeaders: "draft-7", legacyHeaders: false,
    message: { success: false, message: "Too many vendor payment requests. Please try again later." } });
  partner.post("/:assignmentId/vendor-preview", limit, preview);
  partner.post("/:assignmentId/vendor-payment", limit, purchase);
  partner.use((error, req, res, next) => {
    if (error instanceof WalletError) return next(error);
    console.error("Vendor purchase not confirmed:", error.name, error.code);
    res.status(503).json({ success: false, message: "Purchase not confirmed. Refresh the assignment or retry with the same request key." });
  });
}
if (process.env.DP_COLLECTION === "true") {
  const { changeCollection } = require("../services/deliveryCollection.service");
  partner.post("/:assignmentId/collection", changeCollection, (error, req, res, next) => {
    if (error instanceof WalletError) return next(error);
    console.error("Collection not confirmed:", error.name, error.code);
    res.status(503).json({ success: false, message: "Collection not confirmed. Retry with the same request key." });
  });
  admin.get("/cases", async (req, res) => {
    const cases = await DeliveryCase.find({ status: "OPEN", ...page(req) }).sort({ _id: -1 }).limit(30)
      .populate("orderId", "orderNo items").lean();
    const settlements = await Settlement.find({ blockedCaseId: { $in: cases.map(item => item._id) } }).select("blockedCaseId version");
    const versions = new Map(settlements.map(row => [String(row.blockedCaseId), row.version]));
    res.json({ cases: cases.map(item => ({ ...item, settlementVersion: versions.get(String(item._id)) })) });
  });
  admin.post("/cases/:caseId/approve-retry", changeCollection);
  admin.get("/collections", async (req, res) => {
    const collections = await Collection.find(page(req)).sort({ _id: -1 }).limit(30).populate("orderId", "orderNo").lean();
    res.json({ collections });
  });
}
if (process.env.DP_QR === "true") {
  const qr = require("../services/deliveryQr.service");
  partner.post("/:assignmentId/payment-requests", qr.limit, qr.issue, (error, req, res, next) => {
    if (error instanceof WalletError) return next(error);
    console.error("Delivery QR issuance failed:", error.name, error.code);
    res.status(503).json({ success: false, message: "Payment request not confirmed. Retry with the same key." });
  });
}
if (process.env.DP_HANDOVER === "true") {
  partner.post("/:assignmentId/handover", handover, (error, req, res, next) => {
    if (error instanceof WalletError) return next(error);
    console.error("Handover not confirmed:", error.name, error.code);
    res.status(503).json({ success: false, message: "Handover not confirmed. Retry with the same request key." });
  });
}
for (const action of ["accept", "decline", "start-collection"]) {
  partner.post(`/:assignmentId/${action}`, (req, res) => dispatch(req, res, action));
}
admin.use((error, req, res, next) => {
  if (error instanceof WalletError) return res.status(error.status).json({ success: false, message: error.message });
  console.error("Delivery dispatch failed:", error.name, error.code);
  res.status(503).json({ success: false, message: "Dispatch not confirmed. Retry with the same request key." });
});

module.exports = { admin, partner };
