const mongoose = require("mongoose");
const { Schema } = mongoose;
const positive = { type: Number, required: true, min: 1, validate: Number.isSafeInteger, cast: false };
const item = new Schema({
  variantId: { type: Schema.Types.ObjectId, ref: "OrderVariant", required: true },
  quantity: { ...positive, max: 99 },
  seenPrice: positive,
  seenPriceVersion: positive,
  addedAt: { type: Date, default: Date.now },
}, { _id: false });
const cart = new Schema({
  buyerId: { type: Schema.Types.ObjectId, ref: "User", required: true, immutable: true },
  parentId: { type: Schema.Types.ObjectId, ref: "ExploreCategory", required: true, immutable: true },
  items: {
    type: [item], required: true,
    validate: items => items.length <= 50 && new Set(items.map(line => String(line.variantId))).size === items.length,
  },
}, { timestamps: true, versionKey: "version", optimisticConcurrency: true });
cart.index({ buyerId: 1, parentId: 1 }, { unique: true });
module.exports = mongoose.model("Cart", cart);
