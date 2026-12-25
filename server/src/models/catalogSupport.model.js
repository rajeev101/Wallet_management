const mongoose = require("mongoose");

const Artwork = mongoose.model("ExploreArtwork", new mongoose.Schema({
  _id: String, png: { type: Buffer, required: true },
  uploadedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
}, { timestamps: { updatedAt: false } }));

const auditSchema = new mongoose.Schema({
  actor: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
  targetType: String, targetId: mongoose.Schema.Types.ObjectId, action: String,
  reason: String, changes: mongoose.Schema.Types.Mixed, revision: Number,
}, { timestamps: { updatedAt: false } });
auditSchema.index({ targetType: 1, targetId: 1, createdAt: -1 });
const AuditEvent = mongoose.model("AuditEvent", auditSchema);

module.exports = { Artwork, AuditEvent };
