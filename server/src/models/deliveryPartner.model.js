const { Schema, model } = require("mongoose");

const options = { timestamps: true, versionKey: "version", optimisticConcurrency: true, strict: "throw" };
const userRef = { type: Schema.Types.ObjectId, ref: "User", required: true, immutable: true };
const partner = new Schema({
  _id: userRef,
  partnerCode: { type: String, required: true, unique: true, immutable: true, trim: true },
  status: { type: String, enum: ["INVITED", "ACTIVE", "SUSPENDED", "INACTIVE"], default: "INVITED", required: true },
  availability: { type: String, enum: ["OFF_DUTY", "AVAILABLE", "BUSY"], default: "OFF_DUTY", required: true },
  createdBy: userRef,
  activatedAt: Date,
}, options);

const grant = new Schema({
  dpId: userRef,
  kind: { type: String, enum: ["ENROLL", "RESET", "REFRESH"], required: true, immutable: true },
  secretDigest: { type: String, required: true, immutable: true, unique: true, select: false },
  familyId: { type: String, required: true, immutable: true },
  authVersion: { type: Number, required: true, immutable: true },
  state: { type: String, enum: ["ISSUED", "USED", "REVOKED"], default: "ISSUED", required: true },
  expiresAt: { type: Date, required() { return this.kind !== "REFRESH"; }, immutable: true },
  usedAt: Date,
  revokedAt: Date,
}, options);
grant.index({ dpId: 1, kind: 1 }, { unique: true, partialFilterExpression: { state: "ISSUED" } });
grant.index({ familyId: 1, state: 1 });

// Only explicit null denotes persistent renewal. Never revive an expired legacy grant.
function refreshFilter() {
  return { kind: "REFRESH", $or: [{ expiresAt: { $type: "null" } }, { expiresAt: { $gt: new Date() } }] };
}

module.exports = {
  refreshFilter,
  Partner: model("DeliveryPartner", partner, "delivery_partners"),
  Grant: model("DeliveryAccessGrant", grant, "dp_access_grants"),
};
