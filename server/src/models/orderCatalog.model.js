const mongoose = require("mongoose");
const { parseWholeAmount } = require("../../../shared/validation.mjs");
const { Schema } = mongoose;

const mutable = { timestamps: true, optimisticConcurrency: true, versionKey: "version", strict: "throw" };
const ref = (model, required = true) => ({ type: Schema.Types.ObjectId, ref: model, required });
const integer = (min = 0) => ({ type: Number, required: true, min, validate: Number.isSafeInteger, cast: false });
const counter = () => ({ ...integer(), default: 0 });
const code = { type: String, required: true, immutable: true, trim: true, lowercase: true, match: /^[a-z0-9][a-z0-9-]*$/ };
const text = { type: String, required: true, trim: true };
const imageKey = { type: String, match: /^[a-f0-9]{64}$/ };
const unique = values => new Set(values).size === values.length;
const catalogFields = {
  code, name: text, description: { type: String, trim: true, default: "" },
  sortOrder: counter(), updatedBy: ref("User", false),
};

const category = new Schema({
  ...catalogFields,
  parentId: { ...ref("ExploreCategory"), immutable: true },
  icon: text, imageKey, active: { type: Boolean, default: false }, archivedAt: Date,
}, mutable);
category.index({ parentId: 1, code: 1 }, { unique: true });
category.index({ parentId: 1, active: 1, sortOrder: 1, _id: 1 });
category.pre("validate", function () {
  if (this.archivedAt && this.active) this.invalidate("active", "Archived categories cannot be active");
});

const image = new Schema({
  imageKey: { ...imageKey, required: true }, alt: text, position: integer(),
}, { _id: false });
const product = new Schema({
  ...catalogFields,
  categoryId: ref("OrderCategory"),
  status: { type: String, enum: ["DRAFT", "ACTIVE", "INACTIVE", "ARCHIVED"], default: "DRAFT", required: true },
  images: {
    type: [image], required: true,
    validate: {
      validator: images => images.length <= 8 && unique(images.map(i => i.imageKey)) && unique(images.map(i => i.position)),
      message: "Use at most eight images with distinct keys and positions",
    },
  },
}, mutable);
product.index({ code: 1 }, { unique: true });
product.index({ categoryId: 1, status: 1, sortOrder: 1, _id: 1 });
product.pre("validate", async function () {
  if (this.status !== "ACTIVE") return;
  if (!this.images?.length) this.invalidate("images", "Active products require an image");
  if (!await OrderVariant.exists({ productId: this._id, active: true }).session(this.$session())) {
    this.invalidate("status", "Active products require an active pack");
  }
});

const variant = new Schema({
  productId: { ...ref("OrderProduct"), immutable: true },
  sku: { ...text, uppercase: true, immutable: true },
  unit: { type: String, required: true, enum: ["g", "ml", "piece", "packet"], immutable: true },
  packSize: { ...integer(1), immutable: true },
  price: { ...integer(1), set: parseWholeAmount },
  priceVersion: { ...integer(1), default: 1 },
  active: { type: Boolean, default: false }, sortOrder: counter(), updatedBy: ref("User"),
}, mutable);
variant.index({ sku: 1 }, { unique: true });
variant.index({ productId: 1, unit: 1, packSize: 1 }, { unique: true });
variant.index({ productId: 1, active: 1, sortOrder: 1 });
variant.pre("validate", function () {
  if (this.isNew && (this.unit === "kg" || this.unit === "litre")) {
    this.packSize *= 1000;
    this.unit = this.unit === "kg" ? "g" : "ml";
  }
});
variant.pre("save", function () {
  if (!this.isNew && this.isModified("price")) this.priceVersion += 1;
});
variant.statics.createWithInventory = async function (fields, session) {
  if (!session) return this.db.transaction(tx => this.createWithInventory(fields, tx), { writeConcern: { w: "majority" } });
  const pack = await new this(fields).save({ session });
  await new OrderInventory({ variantId: pack._id, updatedBy: pack.updatedBy }).save({ session });
  return pack;
};

const stock = { onHand: counter(), reserved: counter(), sold: counter() };
function validateStock() {
  if (this.reserved > this.onHand) this.invalidate("reserved", "Reserved packs exceed stock on hand");
}
const inventory = new Schema({
  variantId: { ...ref("OrderVariant"), immutable: true, unique: true },
  ...stock, salesPaused: { type: Boolean, default: false }, updatedBy: ref("User", false),
}, mutable);
inventory.pre("validate", validateStock);
inventory.virtual("available").get(function () { return this.onHand - this.reserved; });
const after = new Schema(stock, { _id: false });
after.pre("validate", validateStock);
const movement = new Schema({
  inventoryId: ref("OrderInventory"), sequence: integer(1), orderId: ref("Order", false),
  assignmentId: ref("DeliveryAssignment", false),
  type: { ...text, enum: ["RECEIVE", "RESERVE", "RELEASE", "SALE", "LOSS", "CORRECTION", "PAUSE", "RESUME"] },
  deltaOnHand: integer(Number.MIN_SAFE_INTEGER), deltaReserved: integer(Number.MIN_SAFE_INTEGER),
  deltaSold: integer(Number.MIN_SAFE_INTEGER), after: { type: after, required: true },
  reason: text, actorId: ref("User", false), operationKey: text,
}, { timestamps: { updatedAt: false }, versionKey: false, strict: "throw" });
movement.index({ inventoryId: 1, sequence: 1 }, { unique: true });
movement.index({ inventoryId: 1, operationKey: 1 }, { unique: true });
movement.index({ orderId: 1, createdAt: 1 });
function rejectMutation() { throw new Error("Inventory movements are append-only"); }
movement.pre("save", function () { if (!this.isNew) rejectMutation(); });
movement.pre(["updateOne", "updateMany", "replaceOne", "findOneAndUpdate", "findOneAndReplace",
  "findOneAndDelete", "deleteMany", "bulkWrite"], rejectMutation);
movement.pre("deleteOne", { document: true, query: true }, rejectMutation);

const zone = new Schema({
  code, pincodes: { type: [{ type: String, match: /^[0-9]{6}$/, cast: false, required: true }],
    required: true, validate: values => values.length > 0 },
  fee: integer(), freeAbove: { ...integer(), required: false },
}, { _id: false });
const policy = new Schema({
  deliveryMode: { type: String, enum: ["LEGACY", "DP_V1"] },
  parentId: { ...ref("ExploreCategory"), unique: true, immutable: true },
  merchantId: ref("User"), currency: { type: String, enum: ["INR"], default: "INR", required: true },
  acceptingOrders: { type: Boolean, default: false }, walletEnabled: { type: Boolean, default: false },
  quoteSeconds: integer(1),
  updatedBy: ref("User"),
  zones: { type: [zone], required: true, validate: {
    validator: zones => unique(zones.map(z => z.code)) && unique(zones.flatMap(z => z.pincodes)),
    message: "Zone codes and delivery pincodes must be unique",
  } },
}, mutable);

const OrderVariant = mongoose.model("OrderVariant", variant, "order_product_variants");
const OrderInventory = mongoose.model("OrderInventory", inventory, "order_inventory");
module.exports = {
  OrderCategory: mongoose.model("OrderCategory", category, "order_categories"),
  OrderProduct: mongoose.model("OrderProduct", product, "order_products"),
  OrderVariant,
  OrderInventory,
  OrderMovement: mongoose.model("OrderMovement", movement, "order_inventory_movements"),
  OrderPolicy: mongoose.model("OrderPolicy", policy, "order_policies"),
};
