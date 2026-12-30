const { OrderInventory, OrderMovement } = require("../models/orderCatalog.model");
const { WalletError } = require("./walletPosting.service");

module.exports = async function deliverReservedStock(order, actorId, session, assignmentId) {
  if (order.workflow === "DP_V1" && await OrderMovement.exists({
    orderId: order._id, type: { $in: ["RELEASE", "SALE"] },
  }).session(session)) throw new WalletError(409, "Order reservation was already released or sold.");
  const sorted = [...order.items].sort((a, b) => String(a.variantId).localeCompare(String(b.variantId)));
  for (const { variantId, quantity } of sorted) {
    const stock = await OrderInventory.findOne({ variantId }).session(session);
    if (!stock || stock.reserved < quantity) throw new WalletError(409, "Insufficient stock for this order.");
    // Legacy paid orders predate per-assignment reservations.
    if (order.workflow === "DP_V1" && (!assignmentId || !await OrderMovement.exists({
      inventoryId: stock._id, orderId: order._id, assignmentId, type: "RESERVE",
      deltaReserved: quantity, deltaOnHand: 0, deltaSold: 0,
    }).session(session))) throw new WalletError(409, "Vendor reservation does not match this assignment.");
    stock.onHand -= quantity;
    stock.reserved -= quantity;
    stock.sold += quantity;
    stock.updatedBy = actorId;
    await stock.save({ session });
    await new OrderMovement({
      inventoryId: stock._id, sequence: stock.version, orderId: order._id, actorId, assignmentId, type: "SALE",
      operationKey: `${order.orderNo}-SALE`, reason: `Order ${order.orderNo}`,
      deltaOnHand: -quantity, deltaReserved: -quantity, deltaSold: quantity,
      after: { onHand: stock.onHand, reserved: stock.reserved, sold: stock.sold },
    }).save({ session });
  }
};
