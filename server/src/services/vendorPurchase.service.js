const { Assignment, Settlement, Attempt } = require("../models/deliveryAssignment.model");
const { Order, Checkout } = require("../models/order.model");
const { OrderPolicy, OrderInventory, OrderMovement } = require("../models/orderCatalog.model");
const User = require("../models/user.model");
const Transaction = require("../models/transaction.model");
const { currentItems } = require("../controllers/buyerOrder.controller");
const { activeWallet, atomic, execute, post, WalletError } = require("./walletPosting.service");
const { partnerWallet } = require("./deliveryFunding.service");
const { validId, record, deliveryWorkflowEnabled } = require("./deliveryAssignment.service");
const { digest } = require("./deviceBinding.service");
const { parseWholeAmount, validateStudentId, validationError } = require("../../../shared/validation.mjs");

const maxExposure = parseWholeAmount(process.env.DP_MAX_EXPOSURE_INR);

function input(req, confirm) {
  const body = req.body || {};
  const fields = confirm ? ["vendorId", "expectedVersion", "confirmed", "idempotencyKey"] : ["vendorId"];
  if (!validId(req.params.assignmentId) || !validId(body.vendorId) || Object.keys(body).some(k => !fields.includes(k)) ||
    (confirm && (body.confirmed !== true || !Number.isSafeInteger(body.expectedVersion) || body.expectedVersion < 0))) {
    throw new WalletError(400, "Scan a vendor QR and confirm the current preview. Payment amounts cannot be supplied.");
  }
  return { ...body, assignmentId: req.params.assignmentId, dpId: req.dp.user._id };
}

async function load({ assignmentId, vendorId, dpId, expectedVersion }, session) {
  if (!deliveryWorkflowEnabled()) throw new WalletError(409, "Delivery settlement is unavailable.");
  const assignment = await Assignment.findOne({ _id: assignmentId, dpId, isOpen: true }).session(session);
  if (!assignment) throw new WalletError(404, "Assignment not found.");
  const settlement = await Settlement.findOne({
    _id: assignment.orderId, activeAssignmentId: assignment._id, assignmentGeneration: assignment.generation,
    cancelledAt: null, blockedCaseId: null, purchasingAssignmentId: null, vendorTxId: null,
    vendorState: { $in: ["PENDING", "FAILED"] }, customerState: "AWAITING_PAYMENT", stockState: "NONE",
  }).session(session);
  if (assignment.state !== "COLLECTING" || !settlement ||
    (expectedVersion !== undefined && expectedVersion !== settlement.version)) {
    throw new WalletError(409, "Vendor payment unavailable. Reload this assignment.");
  }
  const order = await Order.findOne({ _id: assignment.orderId, workflow: "DP_V1", status: "PROCESSING",
    paymentStatus: "UNPAID", paymentId: null }).session(session);
  if (!order || !order.merchantId.equals(vendorId) || !settlement.merchantId.equals(order.merchantId)) {
    throw new WalletError(409, "Scanned vendor does not match this order.");
  }
  const amount = order.totals.subtotal;
  if (order.totals.currency !== "INR" || settlement.currency !== "INR" || order.totals.deliveryCharge !== 0 ||
    amount !== order.totals.payable || amount !== settlement.vendorDue || amount !== settlement.buyerDue ||
    !Number.isSafeInteger(amount) || amount <= 0 || order.items.reduce((sum, item) => sum + item.lineTotal, 0) !== amount) {
    throw new WalletError(409, "Invalid delivery settlement terms.");
  }
  const { partner, wallet } = await partnerWallet(dpId, session, true);
  if (partner.availability !== "BUSY") throw new WalletError(409, "Partner not assigned.");
  return { assignment, settlement, order, partner, wallet, amount };
}

async function review({ order, wallet, amount }, session) {
  const vendor = await User.findOne({ _id: order.merchantId, accountType: "vendor", vendorStatus: "approved" })
    .select("name accountType").session(session);
  if (!vendor) return { code: "VENDOR_INACTIVE", message: "Vendor unavailable." };
  if (amount > maxExposure) return { code: "EXPOSURE_LIMIT", message: "Purchase exceeds the partner exposure limit." };
  if (wallet.balance < amount) return { code: "LOW_FLOAT", message: "Insufficient partner wallet funds." };
  const buyer = await User.findOne({ _id: order.buyerId, accountType: { $in: ["student", "customer"] },
    accountVerificationStatus: "verified" }).select("accountType student_id").session(session);
  if (!buyer || (buyer.accountType === "student" && validationError(validateStudentId, buyer.student_id))) {
    return { code: "BUYER_UNAVAILABLE", message: "Customer is not eligible for delivery." };
  }
  let recipient, buyerWallet;
  try {
    recipient = await activeWallet(vendor, session);
    buyerWallet = await activeWallet(buyer, session);
  } catch (error) {
    if (!(error instanceof WalletError)) throw error;
    return { code: "WALLET_INACTIVE", message: "A required wallet is unavailable." };
  }
  if (buyerWallet.balance < amount) return { code: "BUYER_UNAVAILABLE", message: "Customer is not eligible for delivery." };
  const quote = await Checkout.findOne({ _id: order.checkoutId, workflow: "DP_V1", consumedAt: { $ne: null } }).session(session);
  if (!quote || !await OrderPolicy.exists({ _id: quote.policyId, merchantId: vendor._id, parentId: quote.parentId,
    deliveryMode: "DP_V1", walletEnabled: true, version: quote.policyVersion }).session(session)) {
    return { code: "POLICY_CHANGED", message: "Delivery terms changed. Contact dispatch." };
  }
  const packs = await currentItems(quote.parentId, order.items, session);
  if (packs.size !== order.items.length || order.items.some(line => {
    const pack = packs.get(String(line.variantId));
    return !pack || !pack.productId.equals(line.productId) || pack.productVersion !== line.productVersion ||
      pack.priceVersion !== line.priceVersion || pack.price !== line.unitPrice || pack.sku !== line.sku ||
      pack.unit !== line.unit || pack.packSize !== line.packSize || pack.available < line.quantity ||
      line.lineTotal !== pack.price * line.quantity;
  })) return { code: "ITEMS_CHANGED", message: "Stock or product terms changed. Contact dispatch." };
  return { vendor, recipient };
}

async function preview(req, res) {
  const request = input(req, false);
  const result = await atomic(async session => {
    const context = await load(request, session);
    const checked = await review(context, session);
    if (checked.code) return checked;
    const { order, settlement, amount, wallet } = context;
    return { orderNo: order.orderNo, vendorId: checked.vendor._id, vendorName: checked.vendor.name,
      items: order.items, amount, currency: "INR", balance: wallet.balance, version: settlement.version };
  });
  if (result.code) return res.status(409).json({ success: false, ...result });
  res.json({ success: true, ...result });
}

async function reserve(order, assignment, session) {
  const lines = [...order.items].sort((a, b) => String(a.variantId).localeCompare(String(b.variantId)));
  for (const { variantId, quantity } of lines) {
    const stock = await OrderInventory.findOne({ variantId, salesPaused: false }).session(session);
    if (!stock || stock.available < quantity) throw new WalletError(409, "Insufficient stock for this order.");
    stock.reserved += quantity;
    stock.updatedBy = assignment.dpId;
    await stock.save({ session });
    await OrderMovement.create([{
      inventoryId: stock._id, sequence: stock.version, orderId: order._id, assignmentId: assignment._id,
      type: "RESERVE", operationKey: `${order.orderNo}-RESERVE`, actorId: assignment.dpId,
      reason: `Vendor purchase ${order.orderNo}`, deltaOnHand: 0, deltaReserved: quantity, deltaSold: 0,
      after: { onHand: stock.onHand, reserved: stock.reserved, sold: stock.sold },
    }], { session });
  }
}

async function purchase(req, res) {
  const request = input(req, true);
  const { assignmentId, vendorId, expectedVersion, dpId, idempotencyKey } = request;
  const fingerprint = JSON.stringify(["DP_VENDOR", assignmentId, vendorId, expectedVersion]);
  const { response } = await execute(String(dpId), idempotencyKey, fingerprint, async session => {
    const context = await load(request, session);
    const { order, settlement, assignment, partner, wallet, amount } = context;
    const checked = await review(context, session);
    const attempt = new Attempt({
      orderId: order._id, assignmentId, generation: assignment.generation, dpId, payerId: dpId,
      payeeId: order.merchantId, leg: "VENDOR", amount, currency: "INR", requestKeyDigest: digest(idempotencyKey),
      status: checked.code ? "FAILED" : "SUCCEEDED", reasonCode: checked.code,
    });
    const details = { actorId: dpId, attemptId: attempt._id, commandKey: `vendor:${attempt._id}` };
    if (checked.code) {
      await attempt.save({ session });
      settlement.vendorState = "FAILED";
      await record(order, settlement, assignment, null, {
        ...details, eventType: "VendorPaymentFailed", reasonCode: checked.code,
      }, session);
      return { response: { success: false, ...checked, version: settlement.version } };
    }
    // Conflict with concurrent suspension or merchant deactivation before committing money.
    partner.increment();
    await partner.save({ session });
    const approved = await User.updateOne({ _id: order.merchantId, vendorStatus: "approved", accountType: "vendor" },
      { $inc: { deliveryEligibilityVersion: 1 } }, { session, timestamps: false });
    if (!approved.matchedCount) throw new WalletError(409, "Vendor unavailable.");
    await reserve(order, assignment, session);
    const transaction = new Transaction({
      amount, type: "payment", status: "completed", createdBy: dpId, purpose: "DP_VENDOR", currency: "INR",
      dpId, orderId: order._id, assignmentId, merchantId: order.merchantId, attemptId: attempt._id,
      fromWallet: wallet._id, toWallet: checked.recipient._id, description: `Vendor purchase ${order.orderNo}`,
    });
    const balance = await post(transaction, session);
    attempt.transactionId = transaction._id;
    await attempt.save({ session });
    settlement.purchasingAssignmentId = assignment._id;
    settlement.vendorState = "SUCCESS";
    settlement.vendorTxId = transaction._id;
    settlement.vendorPaidAt = transaction.createdAt;
    settlement.exposureSince = transaction.createdAt;
    settlement.stockState = "RESERVED";
    await record(order, settlement, assignment, null, {
      ...details, transactionId: transaction._id, eventType: "VendorPaymentCompleted",
    }, session);
    return { response: { success: true, orderNo: order.orderNo, balance, version: settlement.version,
      transaction: { _id: transaction._id, status: transaction.status, amount, currency: "INR",
        purpose: transaction.purpose, createdAt: transaction.createdAt } } };
  });
  res.status(response.success ? 200 : 409).json(response);
}

module.exports = { preview, purchase };
