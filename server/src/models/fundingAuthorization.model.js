const { Schema, model } = require("mongoose");

const user = { type: Schema.Types.ObjectId, ref: "User" };
const schema = new Schema({
  sourceRef: { type: String, required: true, immutable: true, unique: true },
  purpose: { type: String, enum: ["DP_INITIAL", "DP_ADDITIONAL"], required: true, immutable: true },
  amount: { type: Number, required: true, min: 1, validate: Number.isSafeInteger, immutable: true },
  currency: { type: String, enum: ["INR"], required: true, immutable: true },
  reason: { type: String, required: true, immutable: true },
  recipient: {
    type: new Schema({ name: String, email: String, phone: String, partnerCode: String }, { _id: false }),
    immutable: true,
  },
  dpId: user,
  requestedBy: { ...user, required: true, immutable: true },
  decidedBy: user,
  decidedAt: Date,
  decisionReason: String,
  expiresAt: { type: Date, required: true, immutable: true },
  status: { type: String, enum: ["REQUESTED", "APPROVED", "REJECTED", "CONSUMED"], default: "REQUESTED" },
  transactionId: { type: Schema.Types.ObjectId, ref: "Transaction" },
}, { timestamps: true, strict: "throw", versionKey: "version", optimisticConcurrency: true });

schema.index({ status: 1, _id: -1 });
schema.index({ transactionId: 1 }, { unique: true, partialFilterExpression: { transactionId: { $type: "objectId" } } });
module.exports = model("FundingAuthorization", schema, "funding_authorizations");
