const mongoose = require("mongoose");

const categorySchema = new mongoose.Schema({
  code: { type: String, required: true, immutable: true, unique: true, match: /^[a-z][a-z0-9-]*$/ },
  displayName: { type: String, required: true, trim: true, maxlength: 40 },
  description: { type: String, required: true, trim: true, maxlength: 120 },
  iconKey: { type: String, required: true },
  imageKey: { type: String, default: null, match: /^[a-f0-9]{64}$/ },
  sortOrder: { type: Number, required: true, min: 0, max: 9999 },
  active: { type: Boolean, default: false },
  visibleMobile: { type: Boolean, default: true },
  visibleWeb: { type: Boolean, default: true },
  revision: { type: Number, default: 1 },
  updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
}, { timestamps: true });

module.exports = mongoose.model("ExploreCategory", categorySchema);
