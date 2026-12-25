const { randomUUID } = require("node:crypto");
const { isDeepStrictEqual } = require("node:util");
const { WalletError, atomic, activeWallet } = require("../services/walletPosting.service");
const { parseWholeAmount, validateStudentId, validationError } = require("../../../shared/validation.mjs");
const { Order, Checkout, CustomerAddress, statuses, addressFields } = require("../models/order.model");
const { OrderInventory, OrderMovement, OrderPolicy } = require("../models/orderCatalog.model");
const { AuditEvent } = require("../models/catalogSupport.model");
const Explore = require("../models/exploreCategory.model");
const Cart = require("../models/cart.model");
const User = require("../models/user.model");
const { currentItems } = require("./buyerOrder.controller");

function check(condition, message, status = 409) {
  if (!condition) throw new WalletError(status, message);
}
const validId = value => typeof value === "string" && /^[a-f0-9]{24}$/.test(value);
const addressKeys = Object.keys(addressFields);
const addressData = row => Object.fromEntries(addressKeys.filter(key => row[key] != null).map(key => [key, row[key]]));
const stale = "Checkout changed. Refresh your cart and review again.";

exports.addresses = async (req, res) => {
  const addresses = await CustomerAddress.find({ ownerId: req.user.userId, archivedAt: null })
    .select("-ownerId").sort({ updatedAt: -1, _id: 1 }).lean();
  res.json({ addresses });
};

exports.saveAddress = async (req, res) => {
  const ownerId = req.user.userId;
  const { version, ...fields } = req.body || {};
  const id = req.params.id;
  const address = id ? await CustomerAddress.findOne({ _id: id, ownerId, archivedAt: null }) : new CustomerAddress({ ownerId });
  check(address, "Address not found.", 404);
  if (id) check(version === address.version, "Address changed. Reload before editing.");
  if (req.method === "DELETE") address.archivedAt = new Date();
  else {
    check(Object.keys(fields).every(key => addressKeys.includes(key) && typeof fields[key] === "string"),
      "Invalid address fields.", 400);
    address.set(fields);
  }
  await address.save();
  res.status(id ? 200 : 201).json({ address });
};

async function review(buyerId, cartVersion, addressId, addressVersion, session) {
  const parent = await Explore.findOne({ code: "order", active: true, visibleMobile: true }).session(session);
  check(parent, "Order is closed.");
  const buyer = await User.findById(buyerId).select("accountType student_id accountVerificationStatus").session(session);
  check(buyer && ["student", "customer"].includes(buyer.accountType) && buyer.accountVerificationStatus === "verified",
    "Verify your account before placing an order.", 403);
  if (buyer.accountType === "student") {
    const error = validationError(validateStudentId, buyer.student_id);
    check(!error, error, 400);
  }
  const address = await CustomerAddress.findOne({ _id: addressId, ownerId: buyerId, archivedAt: null }).session(session).lean();
  check(address, "Delivery address not found.", 404);
  check(address.version === addressVersion, "Delivery address changed. Select it again.");
  const policy = await OrderPolicy.findOne({ parentId: parent._id, acceptingOrders: true, walletEnabled: true }).session(session);
  check(policy, "Wallet checkout is not enabled.");
  const zone = policy.zones.find(z => z.pincodes.includes(address.pincode));
  check(zone, "Delivery is unavailable for this pincode.", 400);
  const merchant = await User.findOne({ _id: policy.merchantId, accountType: "vendor", vendorStatus: "approved" })
    .select("accountType name").session(session);
  check(merchant, "The merchant is unavailable.");
  const cart = await Cart.findOne({ buyerId, parentId: parent._id }).session(session);
  check(cart?.items.length && cart.version === cartVersion, stale);
  const packs = await currentItems(parent._id, cart.items, session);
  let subtotal = 0;
  const items = cart.items.map(({ variantId, quantity, seenPrice, seenPriceVersion }) => {
    const pack = packs.get(String(variantId));
    check(pack && pack.available >= quantity && pack.price === seenPrice && pack.priceVersion === seenPriceVersion, stale);
    const lineTotal = pack.price * quantity;
    subtotal += lineTotal;
    check(Number.isSafeInteger(subtotal) && lineTotal > 0, "Order total exceeds the supported amount.", 400);
    return {
      variantId, productId: pack.productId, productVersion: pack.productVersion, priceVersion: pack.priceVersion,
      sku: pack.sku, productName: pack.name, imageKey: pack.imageKey, unit: pack.unit, packSize: pack.packSize,
      quantity, unitPrice: pack.price, lineTotal,
    };
  });
  const deliveryCharge = zone.freeAbove != null && subtotal >= zone.freeAbove ? 0 : zone.fee;
  const payable = subtotal + deliveryCharge;
  check(!validationError(parseWholeAmount, payable), "Invalid order total.", 400);
  const payer = await activeWallet(buyer, session);
  const snapshot = {
    buyerId: buyer._id, merchantId: merchant._id, parentId: parent._id, policyId: policy._id, policyVersion: policy.version,
    cartId: cart._id, cartVersion, addressVersion, items, totals: { currency: "INR", subtotal, deliveryCharge, payable },
    delivery: { ...addressData(address), sourceAddressId: address._id, zoneCode: zone.code },
  };
  return { snapshot, cart, payer, merchant, seconds: policy.quoteSeconds };
}

exports.quote = async (req, res) => {
  const { cartVersion, addressId, addressVersion } = req.body || {};
  check(validId(addressId) && Number.isSafeInteger(cartVersion) && Number.isSafeInteger(addressVersion),
    "Choose a saved address and current cart.", 400);
  const result = await atomic(async session => {
    const { snapshot, payer, merchant, seconds } = await review(req.user.userId, cartVersion, addressId, addressVersion, session);
    const quote = await new Checkout({ ...snapshot, expiresAt: new Date(Date.now() + seconds * 1000) }).save({ session });
    return { quote, balance: payer.balance, merchant: merchant.name };
  });
  res.status(201).json(result);
};

async function deliverReservedStock(order, actorId, session) {
  const type = "SALE";
  const sorted = [...order.items].sort((a, b) => String(a.variantId).localeCompare(String(b.variantId)));
  for (const { variantId, quantity } of sorted) {
    const stock = await OrderInventory.findOne({ variantId }).session(session);
    check(stock && stock.reserved >= quantity, "Insufficient stock for this order.");
    const deltaOnHand = -quantity;
    const deltaReserved = -quantity;
    const deltaSold = quantity;
    stock.onHand += deltaOnHand;
    stock.reserved += deltaReserved;
    stock.sold += deltaSold;
    stock.updatedBy = actorId;
    await stock.save({ session });
    await new OrderMovement({
      inventoryId: stock._id, sequence: stock.version, orderId: order._id, actorId, type,
      operationKey: `${order.orderNo}-${type}`, reason: `Order ${order.orderNo}`,
      deltaOnHand, deltaReserved, deltaSold, after: { onHand: stock.onHand, reserved: stock.reserved, sold: stock.sold },
    }).save({ session });
  }
}

exports.place = async (req, res) => {
  const { checkoutId } = req.body || {};
  check(validId(checkoutId) && Object.keys(req.body).length === 1,
    "Submit only the checkout ID. Payment is not collected.", 400);
  const buyerId = req.user.userId;
  const result = await atomic(async session => {
    const quote = await Checkout.findOne({ _id: checkoutId, buyerId }).session(session);
    check(quote, "Checkout not found.", 404);
    if (quote.consumedAt) {
      const existing = await Order.findOne({ checkoutId, buyerId }).session(session);
      check(existing && !existing.paymentId, "Checkout already used. Check My orders.");
      return { orderNo: existing.orderNo, paymentStatus: existing.paymentStatus, replayed: true };
    }
    check(quote.expiresAt.getTime() > Date.now(), "Checkout expired. Review again.");
    const { snapshot, payer, cart } = await review(buyerId, quote.cartVersion,
      quote.delivery.sourceAddressId, quote.addressVersion, session);
    const original = quote.toObject();
    const current = new Checkout(snapshot).toObject();
    check(Object.keys(snapshot).every(key => isDeepStrictEqual(original[key], current[key])), stale);
    check(payer.balance >= snapshot.totals.payable, "Insufficient wallet balance.", 400);
    const orderNo = `MP-${randomUUID().replaceAll("-", "").slice(0, 20).toUpperCase()}`;
    const { merchantId, items, totals, delivery } = snapshot;
    quote.consumedAt = new Date();
    await quote.save({ session });
    cart.items = [];
    await cart.save({ session });
    const order = await new Order({ orderNo, buyerId, merchantId, items, totals, delivery, checkoutId,
      history: [{ status: "PLACED", actorId: buyerId }] }).save({ session });
    return { orderNo, paymentStatus: order.paymentStatus };
  });
  res.status(201).json(result);
};

exports.list = async (req, res) => {
  const admin = req.user.accountType === "admin";
  const filter = admin ? {} : { buyerId: req.user.userId };
  if (req.query.status) {
    check(statuses.includes(req.query.status), "Invalid order status.", 400);
    filter.status = req.query.status;
  }
  if (req.query.orderNo) {
    check(typeof req.query.orderNo === "string", "Invalid order number.", 400);
    filter.orderNo = req.query.orderNo.trim().toUpperCase();
  }
  if (req.query.before) {
    check(validId(req.query.before), "Invalid cursor.", 400);
    filter._id = { $lt: req.query.before };
  }
  const orders = await Order.find(filter).select("orderNo status createdAt totals version paymentStatus paymentId").sort({ _id: -1 }).limit(31);
  res.json({ orders: orders.slice(0, 30), more: orders.length > 30 });
};

exports.detail = async (req, res) => {
  const filter = { orderNo: req.params.orderNo };
  if (req.user.accountType !== "admin") filter.buyerId = req.user.userId;
  const order = await Order.findOne(filter).select("-history.actorId -buyerId -merchantId -checkoutId");
  check(order, "Order not found.", 404);
  res.json({ order });
};

exports.advance = async (req, res) => {
  const { version, status, reason } = req.body || {};
  check(typeof reason === "string" && reason.trim() && reason.length <= 250, "Enter a reason.", 400);
  const actor = req.user.userId;
  const order = await atomic(async session => {
    const record = await Order.findOne({ orderNo: req.params.orderNo }).session(session);
    check(record, "Order not found.", 404);
    check(record.paymentId && record.paymentStatus === "PAID", "Unpaid orders cannot be processed.");
    const before = record.status;
    check(record.version === version && statuses.includes(status) && statuses.indexOf(status) === statuses.indexOf(before) + 1,
      "Invalid transition or stale order. Reload first.");
    record.status = status;
    record.history.push({ status, actorId: actor });
    if (status === "DELIVERED") await deliverReservedStock(record, actor, session);
    await record.save({ session });
    await AuditEvent.create([{ actor, targetType: "Order", targetId: record._id, action: status,
      revision: record.version, reason: reason.trim(), changes: { before, after: status } }], { session });
    return record;
  });
  res.json({ order });
};

exports.errorHandler = (error, req, res, next) => {
  if (error instanceof WalletError) return res.status(error.status).json({ message: error.message });
  if (error.name === "ValidationError" || error.name === "CastError") {
    console.warn("Order validation failed:", error.path || Object.keys(error.errors));
    return res.status(400).json({ message: req.path.startsWith("/addresses") ? "Check the address, mobile number and pincode." : "Invalid order data." });
  }
  if (error.name === "VersionError") return res.status(409).json({ message: stale });
  return next(error);
};
