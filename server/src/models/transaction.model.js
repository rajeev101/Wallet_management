const mongoose = require("mongoose");
const { parseWholeAmount, validationError, AMOUNT_ERROR } = require("../../../shared/validation.mjs");

const transactionSchema = new mongoose.Schema(
  {
    journaled: { type: Boolean, select: false },
    purpose: { type: String, enum: ["DP_INITIAL", "DP_ADDITIONAL", "DP_VENDOR", "DP_COLLECTION"], immutable: true },
    orderId: { type: mongoose.Schema.Types.ObjectId, ref: "Order", immutable: true },
    assignmentId: { type: mongoose.Schema.Types.ObjectId, ref: "DeliveryAssignment", immutable: true },
    merchantId: { type: mongoose.Schema.Types.ObjectId, ref: "User", immutable: true },
    attemptId: { type: mongoose.Schema.Types.ObjectId, ref: "DeliveryPaymentAttempt", immutable: true },
    dpId: { type: mongoose.Schema.Types.ObjectId, ref: "User", immutable: true },
    fundingId: { type: mongoose.Schema.Types.ObjectId, ref: "FundingAuthorization", immutable: true },
    currency: { type: String, enum: ["INR"], immutable: true },
    fromWallet: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Wallet",
      default: null,
    },
    toWallet: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Wallet",
      default: null,
    },
    type: {
      type: String,
      enum: ["wallet_topup", "payment", "refund"],
      required: true,
    },
    amount: {
      type: Number,
      required: true,
      min: 0,
      validate: { validator: function (value) {
        if (this instanceof mongoose.Document && !this.isNew && !this.isModified("amount")) return true;
        return !validationError(parseWholeAmount, value);
      }, message: AMOUNT_ERROR },
    },
    status: {
      type: String,
      enum: ["pending", "completed", "failed"],
      default: "completed",
    },
    description: {
      type: String,
      trim: true,
      default: "",
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
  },
  {
    timestamps: true,
  }
);

transactionSchema.index({ fundingId: 1 }, { unique: true, partialFilterExpression: { fundingId: { $type: "objectId" } } });
transactionSchema.index({ dpId: 1, createdAt: -1, _id: -1 }, { partialFilterExpression: { dpId: { $type: "objectId" } } });
transactionSchema.index({ dpId: 1, purpose: 1 }, { unique: true, partialFilterExpression: { purpose: "DP_INITIAL" } });
transactionSchema.index({ orderId: 1, purpose: 1 }, { unique: true, partialFilterExpression: { purpose: "DP_VENDOR" } });
transactionSchema.index({ orderId: 1 }, { unique: true, partialFilterExpression: { purpose: "DP_COLLECTION" } });
transactionSchema.index({ attemptId: 1 }, { unique: true, partialFilterExpression: { attemptId: { $type: "objectId" } } });

module.exports = mongoose.model("Transaction", transactionSchema);
