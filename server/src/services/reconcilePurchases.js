const { Settlement, Assignment, Attempt, Collection, DeliveryCase, PaymentToken, Confirmation } = require("../models/deliveryAssignment.model");
const { verifiedReceipt } = require("./deliveryPayment.service");
const { WalletError } = require("./walletPosting.service");
const { Order } = require("../models/order.model");
const { OrderMovement, OrderInventory } = require("../models/orderCatalog.model");

module.exports = async function reconcilePurchases(session, wallets, transactions, issues) {
  const accounts = new Map(wallets.map(wallet => [String(wallet._id), wallet]));
  const purchases = new Map(transactions.filter(tx => tx.purpose === "DP_VENDOR").map(tx => [String(tx._id), tx]));
  const payments = new Map(transactions.filter(tx => tx.purpose === "DP_COLLECTION").map(tx => [String(tx._id), tx]));
  const consumed = new Set((await PaymentToken.distinct("attemptId", { state: "CONSUMED" }).session(session)).map(String));
  const completed = new Set((await Attempt.distinct("_id", { leg: "CUSTOMER", status: "SUCCEEDED" }).session(session)).map(String));
  const attempts = await Attempt.find({ leg: "VENDOR", status: "SUCCEEDED" }).session(session).lean();
  const successful = new Map(attempts.map(attempt => [String(attempt._id), attempt]));
  const reserved = new Map();
  const handovers = new Set((await Confirmation.distinct("_id").session(session)).map(String));
  const collections = new Map((await Collection.find().session(session).lean()).map(row => [String(row.orderId), row]));
  const cases = new Map((await DeliveryCase.find({ status: "OPEN" }).session(session).lean()).map(row => [String(row.orderId), row]));
  const settlements = await Settlement.find({ $or: [{ vendorState: "SUCCESS" }, { vendorTxId: { $ne: null } }] }).session(session).lean();
  for (const settlement of settlements) {
    const tx = purchases.get(String(settlement.vendorTxId));
    const attempt = successful.get(String(tx?.attemptId));
    const payer = accounts.get(String(tx?.fromWallet));
    const recipient = accounts.get(String(tx?.toWallet));
    const order = await Order.findById(settlement._id).session(session).lean();
    const assignment = await Assignment.findById(settlement.purchasingAssignmentId).session(session).lean();
    if (!tx || !attempt || !assignment || !order || order.workflow !== "DP_V1" ||
      settlement.vendorState !== "SUCCESS" || !settlement.vendorPaidAt ||
      tx.type !== "payment" || tx.currency !== "INR" || tx.amount !== settlement.vendorDue ||
      tx.amount !== order.totals.subtotal || !order._id.equals(tx.orderId) ||
      !order.merchantId.equals(tx.merchantId) || !order.merchantId.equals(settlement.merchantId) ||
      !assignment._id.equals(tx.assignmentId) || !assignment.dpId.equals(tx.dpId) ||
      !assignment.dpId.equals(tx.createdBy) || !assignment.orderId.equals(order._id) ||
      payer?.ownerType !== "delivery_partner" || !payer.owner.equals(tx.dpId) ||
      recipient?.ownerType !== "vendor" || !recipient.owner.equals(tx.merchantId) ||
      !tx._id.equals(attempt.transactionId) || attempt.amount !== tx.amount ||
      !order._id.equals(attempt.orderId) || !assignment._id.equals(attempt.assignmentId) ||
      !assignment.dpId.equals(attempt.payerId) || !assignment.dpId.equals(attempt.dpId) ||
      assignment.generation !== attempt.generation || attempt.currency !== tx.currency ||
      !order.merchantId.equals(attempt.payeeId)) {
      issues.push(`Invalid vendor settlement ${settlement._id}`);
    }
    if (order && assignment) {
      const collected = settlement.stockState === "COLLECTED";
      if (order.status === "DELIVERED" || settlement.deliveredAt || assignment.state === "COMPLETED") {
        const deliveries = order.history.filter(item => item.status === "DELIVERED");
        if (!handovers.delete(String(order._id)) || order.status !== "DELIVERED" || order.paymentStatus !== "PAID" ||
          assignment.state !== "COMPLETED" || assignment.isOpen || !settlement.deliveredAt ||
          deliveries.length !== 1 || !assignment.dpId.equals(deliveries[0].actorId) ||
          deliveries[0].at?.getTime() !== settlement.deliveredAt.getTime()) issues.push(`Invalid handover ${order._id}`);
      }
      if (order.paymentStatus === "PAID" || settlement.buyerTxId || settlement.customerState === "SUCCESS" ||
        assignment.state === "PAYMENT_CONFIRMED") {
        try {
          const validated = await verifiedReceipt(order, session);
          const payment = payments.get(String(validated._id));
          if (!payment || !collected || settlement.exposureSince || !settlement.buyerPaidAt ||
            !assignment.dpId.equals(payment.dpId) || !tx?.fromWallet?.equals(payment.toWallet) ||
            payment.amount !== tx.amount || !completed.delete(String(payment.attemptId)) ||
            !consumed.delete(String(payment.attemptId))) issues.push(`Invalid buyer settlement ${order._id}`);
          payments.delete(String(validated._id));
        } catch (error) {
          if (!(error instanceof WalletError)) throw error;
          issues.push(`Unverified buyer receipt ${order._id}`);
        }
      } else if (!settlement.exposureSince) issues.push(`Missing vendor exposure ${order._id}`);
      const receipt = collections.get(String(order._id));
      const issue = cases.get(String(order._id));
      const sales = await OrderMovement.find({ orderId: order._id, type: "SALE" }).session(session).lean();
      const moves = await OrderMovement.find({ orderId: order._id, type: { $in: ["RESERVE", "RELEASE"] } }).session(session).lean();
      const stock = await OrderInventory.find({ variantId: { $in: order.items.map(line => line.variantId) } }).session(session).lean();
      if (issue || settlement.blockedCaseId || assignment.state === "BLOCKED") {
        if (!issue || !issue._id.equals(settlement.blockedCaseId) || !assignment._id.equals(issue.assignmentId) ||
          assignment.state !== "BLOCKED" || collected) issues.push(`Invalid collection case ${order._id}`);
      }
      if (collected) {
        if (!receipt || !["COLLECTED", "AWAITING_CUSTOMER_PAYMENT", "PAYMENT_CONFIRMED", "COMPLETED"].includes(assignment.state) || !assignment._id.equals(receipt.assignmentId) ||
          !assignment.dpId.equals(receipt.dpId) || !receipt.vendorTxId.equals(settlement.vendorTxId) ||
          receipt.collectedAt?.getTime() !== assignment.collectedAt?.getTime() ||
          receipt.actual.length !== order.items.length || sales.length !== order.items.length ||
          order.items.some(line => {
            const inventory = stock.find(row => row.variantId.equals(line.variantId));
            const sale = sales.find(row => row.inventoryId.equals(inventory?._id));
            const actual = receipt.actual.find(row => row.variantId.equals(line.variantId));
            return !sale || !assignment._id.equals(sale.assignmentId) || actual?.quantity !== line.quantity ||
              sale.deltaOnHand !== -line.quantity || sale.deltaReserved !== -line.quantity || sale.deltaSold !== line.quantity;
          })) issues.push(`Invalid collection ${order._id}`);
      } else {
        if (settlement.stockState !== "RESERVED" || receipt || sales.length || ["COLLECTED", "AWAITING_CUSTOMER_PAYMENT"].includes(assignment.state)) {
          issues.push(`Unexpected collection ${order._id}`);
        }
        for (const line of order.items) {
          const id = String(line.variantId);
          reserved.set(id, (reserved.get(id) || 0) + line.quantity);
        }
      }
      cases.delete(String(order._id));
      collections.delete(String(order._id));
      if (moves.length !== order.items.length || order.items.some(line => {
        const inventory = stock.find(row => row.variantId.equals(line.variantId));
        const move = moves.find(row => row.inventoryId.equals(inventory?._id));
        return !move || move.type !== "RESERVE" || !assignment._id.equals(move.assignmentId) || move.deltaReserved !== line.quantity ||
          move.deltaOnHand !== 0 || move.deltaSold !== 0 || inventory.reserved < (reserved.get(String(line.variantId)) || 0);
      })) issues.push(`Invalid vendor reservation ${settlement._id}`);
    }
    purchases.delete(String(settlement.vendorTxId));
    successful.delete(String(tx?.attemptId));
  }
  for (const id of purchases.keys()) issues.push(`Orphan vendor posting ${id}`);
  for (const id of payments.keys()) issues.push(`Orphan buyer posting ${id}`);
  for (const id of completed) issues.push(`Orphan buyer attempt ${id}`);
  for (const id of consumed) issues.push(`Orphan consumed request ${id}`);
  for (const id of successful.keys()) issues.push(`Orphan vendor attempt ${id}`);
  for (const id of collections.keys()) issues.push(`Orphan collection ${id}`);
  for (const id of handovers) issues.push(`Orphan handover ${id}`);
  for (const id of cases.keys()) issues.push(`Orphan collection case ${id}`);
};
