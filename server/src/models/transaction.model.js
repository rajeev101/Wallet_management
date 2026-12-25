const mongoose = require("mongoose");
const { parseWholeAmount, validationError, AMOUNT_ERROR } = require("../../../shared/validation.mjs");

const transactionSchema = new mongoose.Schema(
  {
    journaled: { type: Boolean, select: false },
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

module.exports = mongoose.model("Transaction", transactionSchema);
