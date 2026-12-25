const { Schema, model } = require("mongoose");
const ref = name => ({ type: Schema.Types.ObjectId, ref: name, required: true, immutable: true });
const text = { type: String, required: true, trim: true, maxlength: 150 };
const count = { type: Number, required: true, validate: Number.isSafeInteger, min: 0 };
const options = { timestamps: true, versionKey: "version", optimisticConcurrency: true, strict: "throw" };
const addressFields = {
  recipientName: text, mobile: { ...text, match: /^[6-9]\d{9}$/ },
  house: text, streetArea: text, city: text, state: text, pincode: { ...text, match: /^\d{6}$/ },
  landmark: { type: String, trim: true, maxlength: 150 },
  type: { type: String, required: true, enum: ["HOME", "OFFICE", "OTHER"] },
};
const address = new Schema({ ownerId: ref("User"), ...addressFields, archivedAt: Date }, options);
address.index({ ownerId: 1, updatedAt: -1, _id: 1 });

const line = new Schema({
  productId: ref("OrderProduct"), variantId: ref("OrderVariant"), sku: String, productName: String,
  imageKey: String, packSize: count, unit: String, quantity: { ...count, min: 1, max: 99 },
  priceVersion: count, productVersion: count, unitPrice: count, lineTotal: count,
}, { _id: false });
const totals = new Schema({
  currency: { type: String, enum: ["INR"], required: true }, subtotal: count,
  deliveryCharge: count, payable: { ...count, min: 1 },
}, { _id: false });
const snapshot = {
  buyerId: ref("User"), merchantId: ref("User"),
  items: { type: [line], immutable: true, validate: items => items.length > 0 && items.length <= 50 },
  totals: { type: totals, required: true, immutable: true },
  delivery: { type: new Schema({ ...addressFields, sourceAddressId: ref("CustomerAddress"), zoneCode: text }, { _id: false }),
    required: true, immutable: true },
};
const quote = new Schema({
  ...snapshot, parentId: ref("ExploreCategory"), cartId: ref("Cart"), cartVersion: count,
  policyId: ref("OrderPolicy"), policyVersion: count, addressVersion: count,
  expiresAt: { type: Date, required: true }, consumedAt: Date,
}, options);
quote.index({ buyerId: 1, createdAt: -1 });
quote.index({ expiresAt: 1 });

const statuses = ["PLACED", "CONFIRMED", "PROCESSING", "DELIVERED"];
const order = new Schema({
  ...snapshot, orderNo: { ...text, immutable: true, unique: true },
  checkoutId: { ...ref("Checkout"), unique: true },
  paymentId: { ...ref("Transaction"), required: false },
  paymentMethod: { type: String, immutable: true, enum: ["WALLET"] },
  paymentStatus: { type: String, enum: ["UNPAID", "PAID"], required: true,
    default: function () { return this.paymentId ? "PAID" : "UNPAID"; } },
  status: { type: String, enum: statuses, default: "PLACED" },
  history: [{ _id: false, status: { type: String, enum: statuses, required: true }, actorId: ref("User"), at: { type: Date, default: Date.now } }],
}, options);
order.index({ paymentId: 1 }, { name: "unique_order_payment", unique: true, partialFilterExpression: { paymentId: { $type: "objectId" } } });
order.index({ buyerId: 1, createdAt: -1, _id: -1 });
order.index({ status: 1, createdAt: -1, _id: -1 });
order.index({ createdAt: -1, _id: -1 });

module.exports = {
  CustomerAddress: model("CustomerAddress", address, "customer_addresses"),
  Checkout: model("Checkout", quote, "checkouts"),
  Order: model("Order", order, "orders"),
  statuses, addressFields,
};
