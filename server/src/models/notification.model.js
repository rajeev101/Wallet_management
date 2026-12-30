const mongoose = require("mongoose");

const notificationSchema = new mongoose.Schema(
  {
    recipient: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    text: {
      type: String,
      required: true,
      trim: true,
    },
    isRead: {
      type: Boolean,
      default: false,
    },
    eventKey: String,
    hiddenAt: Date,
    type: {
      type: String,
      enum: ["wallet_request", "wallet_status", "payment", "delivery"],
      required: true,
    },
  },
  { timestamps: true }
);

notificationSchema.index({ eventKey: 1 }, { unique: true, partialFilterExpression: { eventKey: { $type: "string" } } });
module.exports = mongoose.model("Notification", notificationSchema);
