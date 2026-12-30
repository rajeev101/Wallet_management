const { Schema, model } = require("mongoose");

const ref = (name, required = true) => ({ type: Schema.Types.ObjectId, ref: name, required });
const options = { timestamps: true, versionKey: "version", optimisticConcurrency: true, strict: "throw" };
const settlement = new Schema({
  deliveryFrom: { type: Date, immutable: true },
  preferredSlot: { type: String, enum: Object.keys(require("../../../shared/deliverySlots.json")), immutable: true },
  _id: ref("Order"),
  orderNo: { type: String, required: true, immutable: true, unique: true },
  merchantId: ref("User"),
  vendorDue: { type: Number, required: true, min: 1, validate: Number.isSafeInteger, immutable: true },
  buyerDue: { type: Number, required: true, min: 1, validate: Number.isSafeInteger, immutable: true },
  currency: { type: String, enum: ["INR"], required: true },
  vendorState: { type: String, default: "PENDING" },
  customerState: { type: String, default: "AWAITING_PAYMENT" },
  activeTokenId: ref("DeliveryPaymentToken", false),
  stockState: { type: String, default: "NONE" },
  assignmentGeneration: { type: Number, default: 0 },
  activeAssignmentId: ref("DeliveryAssignment", false),
  purchasingAssignmentId: ref("DeliveryAssignment", false),
  vendorTxId: ref("Transaction", false),
  vendorPaidAt: Date,
  buyerTxId: ref("Transaction", false),
  buyerPaidAt: Date,
  exposureSince: Date,
  blockedCaseId: ref("DeliveryCase", false),
  cancelledAt: Date,
  deliveredAt: Date,
  sequence: { type: Number, default: 0 },
}, options);
settlement.index({ cancelledAt: 1, activeAssignmentId: 1, _id: -1 });
settlement.index({ vendorTxId: 1 }, { unique: true, partialFilterExpression: { vendorTxId: { $type: "objectId" } } });
settlement.index({ buyerTxId: 1 }, { unique: true, partialFilterExpression: { buyerTxId: { $type: "objectId" } } });

const assignment = new Schema({
  orderId: ref("Order"), dpId: ref("User"), assignedBy: ref("User"),
  previousId: ref("DeliveryAssignment", false),
  generation: { type: Number, required: true },
  state: { type: String, required: true, enum: ["ASSIGNED", "ACCEPTED", "COLLECTING", "BLOCKED", "COLLECTED", "AWAITING_CUSTOMER_PAYMENT", "PAYMENT_CONFIRMED", "COMPLETED", "REASSIGNED", "DECLINED", "EXPIRED", "CANCELLED"] },
  isOpen: { type: Boolean, required: true },
  offerExpiresAt: { type: Date, required: true },
  acceptedAt: Date, collectingAt: Date, collectedAt: Date, closedAt: Date,
}, options);
assignment.index({ orderId: 1, generation: 1 }, { unique: true });
for (const field of ["orderId", "dpId"]) {
  assignment.index({ [field]: 1 }, { unique: true, partialFilterExpression: { isOpen: true } });
}
assignment.index({ state: 1, offerExpiresAt: 1 });
assignment.index({ dpId: 1, _id: -1 });

const event = new Schema({
  orderId: ref("Order"), assignmentId: ref("DeliveryAssignment", false),
  actorId: ref("User", false), dpId: ref("User", false),
  sequence: { type: Number, required: true },
  eventType: { type: String, required: true },
  transactionId: ref("Transaction", false),
  attemptId: ref("DeliveryPaymentAttempt", false),
  reasonCode: String,
  commandKey: { type: String, required: true, unique: true },
  fingerprint: String, reason: String,
  result: { state: String, version: Number, assignmentId: ref("DeliveryAssignment", false),
    caseId: ref("DeliveryCase", false), collectedAt: Date, handedOverAt: Date, requestId: ref("DeliveryPaymentAttempt", false), expiresAt: Date },
}, { timestamps: { updatedAt: false }, versionKey: false, strict: "throw" });
event.index({ orderId: 1, sequence: 1 }, { unique: true });

const attempt = new Schema({
  orderId: ref("Order"), assignmentId: ref("DeliveryAssignment"), generation: { type: Number, required: true },
  dpId: ref("User"), payerId: ref("User"), payeeId: ref("User"),
  leg: { type: String, enum: ["VENDOR", "CUSTOMER"], required: true },
  amount: { type: Number, min: 1, validate: Number.isSafeInteger, required: true },
  currency: { type: String, enum: ["INR"], required: true },
  requestKeyDigest: { type: String, required: true },
  status: { type: String, enum: ["READY", "REVOKED", "EXPIRED", "SUCCEEDED", "FAILED"], required: true },
  reasonCode: String, transactionId: ref("Transaction", false),
}, { timestamps: { updatedAt: false }, versionKey: false, strict: "throw" });
attempt.index({ payerId: 1, requestKeyDigest: 1 }, { unique: true });
attempt.index({ orderId: 1, leg: 1 }, { unique: true, partialFilterExpression: { status: "SUCCEEDED" } });
attempt.index({ transactionId: 1 }, { unique: true, partialFilterExpression: { transactionId: { $type: "objectId" } } });
attempt.index({ leg: 1, _id: -1 });

const token = new Schema({
  attemptId: ref("DeliveryPaymentAttempt"), orderId: ref("Order"), assignmentId: ref("DeliveryAssignment"),
  generation: { type: Number, required: true },
  tokenDigest: { type: String, required: true, unique: true, select: false },
  nonceDigest: { type: String, required: true, unique: true, select: false },
  keyId: { type: String, required: true },
  purpose: { type: String, enum: ["DELIVERY_COLLECTION"], required: true },
  issuedAt: { type: Date, required: true }, expiresAt: { type: Date, required: true },
  state: { type: String, enum: ["ACTIVE", "REVOKED", "EXPIRED", "CONSUMED"], required: true },
  revokedAt: Date, consumedAt: Date,
}, options);
token.index({ attemptId: 1 }, { unique: true });
token.index({ orderId: 1 }, { unique: true, partialFilterExpression: { state: "ACTIVE" } });
token.index({ state: 1, expiresAt: 1 });

const observedLine = new Schema({
  variantId: ref("OrderVariant"),
  quantity: { type: Number, required: true, min: 0, validate: Number.isSafeInteger },
}, { _id: false, versionKey: false, strict: "throw" });
const collection = new Schema({
  orderId: ref("Order"), assignmentId: ref("DeliveryAssignment"), dpId: ref("User"),
  vendorTxId: ref("Transaction"), actual: [observedLine], collectedAt: { type: Date, required: true },
}, { timestamps: { updatedAt: false }, versionKey: false, strict: "throw" });
for (const key of ["orderId", "assignmentId", "vendorTxId"]) collection.index({ [key]: 1 }, { unique: true });
collection.index({ dpId: 1, collectedAt: -1 });

const confirmation = new Schema({
  _id: ref("Order"), assignmentId: ref("DeliveryAssignment"), dpId: ref("User"),
  buyerTxId: ref("Transaction"), confirmedBy: ref("User"),
  handedOverAt: { type: Date, required: true },
  method: { type: String, required: true, enum: ["DP_ATTESTATION"] },
}, { timestamps: { updatedAt: false }, versionKey: false, strict: "throw" });
confirmation.eachPath((key, path) => path.immutable(true));
confirmation.index({ assignmentId: 1 }, { unique: true });
confirmation.index({ buyerTxId: 1 }, { unique: true });
confirmation.index({ dpId: 1, handedOverAt: -1, _id: -1 });
confirmation.index({ handedOverAt: -1, _id: -1 });

const deliveryCase = new Schema({
  orderId: ref("Order"), assignmentId: ref("DeliveryAssignment"), openedBy: ref("User"),
  kind: { type: String, enum: ["QUANTITY_MISMATCH"], required: true },
  observedLines: [observedLine],
  status: { type: String, enum: ["OPEN", "RETRY_APPROVED", "PICKUP_CONFIRMED"], required: true },
  resolvedBy: ref("User", false), resolvedAt: Date,
  approvedBy: ref("User", false), approvedAt: Date, reason: String,
}, options);
deliveryCase.index({ orderId: 1 }, { unique: true, partialFilterExpression: { status: "OPEN" } });
deliveryCase.index({ status: 1, _id: -1 });

module.exports = {
  Confirmation: model("DeliveryConfirmation", confirmation, "delivery_confirmations"),
  PaymentToken: model("DeliveryPaymentToken", token, "delivery_payment_tokens"),
  Collection: model("DeliveryCollection", collection, "delivery_collections"),
  DeliveryCase: model("DeliveryCase", deliveryCase, "delivery_cases"),
  Attempt: model("DeliveryPaymentAttempt", attempt, "delivery_payment_attempts"),
  Settlement: model("DeliverySettlement", settlement, "delivery_settlements"),
  Assignment: model("DeliveryAssignment", assignment, "delivery_assignments"),
  Event: model("DeliveryEvent", event, "delivery_events"),
};
